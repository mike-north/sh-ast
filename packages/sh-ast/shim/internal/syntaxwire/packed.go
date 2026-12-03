package syntaxwire

import (
	"encoding/binary"
	"fmt"
	"reflect"
	"sort"

	"eslint-sh-shim/internal/heredocwire"
	"mvdan.cc/sh/v3/syntax"
)

// Packed requests use the same lexicographic type and field order as the
// generated TypeScript schema. The first byte is NUL, which distinguishes
// them from the JSON spelling. Interface tags are one-based concrete type
// indices, with the high bit reserved for typed nil.
var packedTypes = func() []reflect.Type {
	names := make([]string, 0, len(nodeTypes))
	for name := range nodeTypes {
		names = append(names, name)
	}
	sort.Strings(names)
	if len(names) >= 128 {
		panic("packed syntax type tags exceed seven bits")
	}
	types := make([]reflect.Type, 1, len(names)+1)
	for _, name := range names {
		types = append(types, reflect.PointerTo(nodeTypes[name]))
	}
	return types
}()

// DecodePrintNode reconstructs the current tree directly from the print
// request. Other operations and unusual inputs retain the JSON representation.
func DecodePrintNode(payload string) (syntax.Node, error) {
	if len(payload) == 0 || payload[0] != 0 {
		return DecodeNode([]byte(payload))
	}
	var node syntax.Node
	reader := packedReader{rest: payload[1:]}
	if err := reader.decode(reflect.ValueOf(&node).Elem()); err != nil {
		return nil, err
	}
	if node == nil || len(reader.rest) != 0 {
		return nil, fmt.Errorf("invalid packed syntax root or trailing bytes")
	}
	return node, nil
}

// packedReader borrows the request for the duration of printing. Its strings
// can reference those bytes because the bridge pins the complete input until
// the print response has been collected.
type packedReader struct {
	rest string
}

func (r *packedReader) take(n int) string {
	if len(r.rest) < n {
		return ""
	}
	text := r.rest[:n]
	r.rest = r.rest[n:]
	return text
}

type packedFrame struct {
	target reflect.Value
	fields []fieldPlan // nil for slices
	next   int
}

// decode fills Go storage in a single pass. Only open containers require
// frames, so a deep command chain neither needs native recursion nor keeps
// a parallel tree of transport values alive.
func (r *packedReader) decode(target reflect.Value) error {
	var stack []packedFrame
	for {
		if target.Type() == positionType {
			raw := r.take(13)
			if raw == "" {
				return fmt.Errorf("truncated packed position")
			}
			flags := raw[12]
			if flags > 7 {
				return fmt.Errorf("invalid packed position flags")
			}
			pos, err := positionFromObservations(Position{
				Offset:         uint(binary.LittleEndian.Uint32([]byte(raw[0:4]))),
				Line:           uint(binary.LittleEndian.Uint32([]byte(raw[4:8]))),
				Col:            uint(binary.LittleEndian.Uint32([]byte(raw[8:12]))),
				IsValid:        flags&1 != 0,
				IsRecovered:    flags&2 != 0,
				OffsetOverflow: flags&4 != 0,
			})
			if err != nil {
				return err
			}
			*target.Addr().Interface().(*syntax.Pos) = pos
		} else {
			switch target.Kind() {
			case reflect.Interface:
				raw := r.take(1)
				if raw == "" {
					return fmt.Errorf("truncated packed interface")
				}
				tag := raw[0]
				if tag != 0 {
					id := int(tag & 0x7f)
					if id == 0 || id >= len(packedTypes) || !packedTypes[id].Implements(target.Type()) {
						return fmt.Errorf("invalid packed type for %s", target.Type())
					}
					typ := packedTypes[id]
					if tag&0x80 != 0 {
						target.Set(reflect.Zero(typ))
					} else {
						value := reflect.New(typ.Elem())
						target.Set(value)
						target = value.Elem()
						continue
					}
				}
			case reflect.Pointer:
				switch r.take(1) {
				case "\x00":
				case "\x01":
					value := reflect.New(target.Type().Elem())
					target.Set(value)
					target = value.Elem()
					continue
				default:
					return fmt.Errorf("invalid packed pointer for %s", target.Type())
				}
			case reflect.Struct:
				fields, ok := plans[target.Type()]
				if !ok {
					return fmt.Errorf("invalid packed struct %s", target.Type())
				}
				if target.Type() == heredocwire.Redirect {
					flags := r.take(1)
					if flags == "" {
						return fmt.Errorf("truncated packed heredoc flags")
					}
					if err := heredocwire.Init(target, uint64(flags[0])); err != nil {
						return err
					}
				}
				stack = append(stack, packedFrame{target: target, fields: fields})
			case reflect.Slice, reflect.String, reflect.Uint8, reflect.Uint32:
				raw := r.take(4)
				if raw == "" {
					return fmt.Errorf("truncated packed value for %s", target.Type())
				}
				value := uint64(binary.LittleEndian.Uint32([]byte(raw)))
				switch target.Kind() {
				case reflect.Slice:
					if value != 0 {
						count := int(value - 1)
						// Every supported slice element occupies at least one wire byte.
						if count > len(r.rest) {
							return fmt.Errorf("invalid packed slice length %d", count)
						}
						target.Set(reflect.MakeSlice(target.Type(), count, count))
						stack = append(stack, packedFrame{target: target})
					}
				case reflect.String:
					if value > uint64(len(r.rest)) {
						return fmt.Errorf("truncated packed string")
					}
					target.SetString(r.take(int(value)))
				default:
					if target.OverflowUint(value) {
						return fmt.Errorf("integer overflows %s", target.Type())
					}
					target.SetUint(value)
				}
			case reflect.Bool:
				switch r.take(1) {
				case "\x00":
				case "\x01":
					target.SetBool(true)
				default:
					return fmt.Errorf("expected packed boolean")
				}
			default:
				return fmt.Errorf("unsupported packed destination %s", target.Type())
			}
		}
		for {
			if len(stack) == 0 {
				return nil
			}
			frame := &stack[len(stack)-1]
			if frame.fields == nil {
				if frame.next < frame.target.Len() {
					target = frame.target.Index(frame.next)
					frame.next++
					break
				}
			} else {
				for frame.next < len(frame.fields) && frame.fields[frame.next].index < 0 {
					frame.next++ // Type is encoded by the enclosing interface, when present.
				}
				if frame.next < len(frame.fields) {
					field := frame.fields[frame.next]
					target = wireFieldValue(frame.target, field.index, field.name)
					frame.next++
					break
				}
			}
			stack = stack[:len(stack)-1]
		}
	}
}
