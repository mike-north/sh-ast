// Package heredocwire preserves the selected fork's private printer metadata.
package heredocwire

import (
	"fmt"
	"reflect"
	"strings"
	"sync"

	"mvdan.cc/sh/v3/syntax"
	"mvdan.cc/sh/v3/syntax/typedjson"
)

const Key = "$HeredocFlags"

var Redirect = reflect.TypeFor[syntax.Redirect]()

// The selected fork stores two flags in hdocInfo. Reflection can read its
// integer value safely. Only this known private field is part of the bridge.
var infoIndex = func() int {
	field, ok := Redirect.FieldByName("hdocInfo")
	if !ok || field.IsExported() || field.Type.Kind() != reflect.Uint8 {
		panic("unsupported syntax.Redirect heredoc metadata")
	}
	return field.Index[0]
}()

func IsFlagsField(typ reflect.Type, index int) bool {
	return typ == Redirect && index == infoIndex
}

func Flags(redirect reflect.Value) uint64 {
	return redirect.Field(infoIndex).Uint()
}

const MaxFlags = 3

// The fork's typed JSON API can restore these flags on an otherwise empty
// Redirect. Cache those value templates; the bridge fills the exported fields
// afterwards using its own lossless position and byte codecs.
var templates = sync.OnceValues(func() ([MaxFlags + 1]syntax.Redirect, error) {
	var values [MaxFlags + 1]syntax.Redirect
	for flags := 1; flags <= MaxFlags; flags++ {
		data := fmt.Sprintf(`{"Type":"Redirect","HdocPartial":%t,"HdocZsh":%t}`, flags&1 != 0, flags&2 != 0)
		node, err := typedjson.Decode(strings.NewReader(data))
		if err != nil {
			return values, err
		}
		redirect, ok := node.(*syntax.Redirect)
		if !ok || Flags(reflect.ValueOf(*redirect)) != uint64(flags) {
			return values, fmt.Errorf("the selected fork changed syntax.Redirect heredoc flags")
		}
		values[flags] = *redirect
	}
	return values, nil
})

func Init(redirect reflect.Value, flags uint64) error {
	if flags > MaxFlags {
		return fmt.Errorf("invalid syntax.Redirect heredoc flags")
	}
	if flags == 0 {
		return nil
	}
	values, err := templates()
	if err != nil {
		return err
	}
	redirect.Set(reflect.ValueOf(values[flags]))
	return nil
}
