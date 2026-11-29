package syntaxwire

import (
	"strings"
	"testing"

	"mvdan.cc/sh/v3/syntax"
)

func TestPackedPrintLiteral(t *testing.T) {
	// Lit is the 28th type in the schema. Its fields are Value, ValueEnd,
	// ValuePos in that order, regardless of the Go declaration order.
	const header = "\x00\x1c"
	const value = "\x03\x00\x00\x00x\x00\xfe"
	const end = "\x03\x00\x00\x00\x01\x00\x00\x00\x04\x00\x00\x00\x01"
	const start = "\x00\x00\x00\x00\x01\x00\x00\x00\x01\x00\x00\x00\x01"
	payload := header + value + end + start

	node, err := DecodePrintNode(payload)
	if err != nil {
		t.Fatal(err)
	}
	lit, ok := node.(*syntax.Lit)
	if !ok || lit.Value != "x\x00\xfe" || lit.ValuePos != syntax.NewPos(0, 1, 1) || lit.ValueEnd != syntax.NewPos(3, 1, 4) {
		t.Fatalf("unexpected packed literal: %#v", node)
	}

	for _, bad := range []string{payload + "\x00", payload[:len(payload)-1], header + "\xff\xff\xff\xff"} {
		if _, err := DecodePrintNode(bad); err == nil {
			t.Errorf("accepted malformed packed request %q", bad)
		}
	}
	typedNil, err := DecodePrintNode("\x00\x9c")
	if lit, ok := typedNil.(*syntax.Lit); err != nil || !ok || lit != nil {
		t.Fatalf("unexpected typed nil result: %#v, %v", typedNil, err)
	}

	const expansion = "\x00\x14" // An auxiliary Expansion does not implement Node.
	if _, err := DecodePrintNode(expansion); err == nil || !strings.Contains(err.Error(), "invalid packed type") {
		t.Fatalf("accepted auxiliary root: %v", err)
	}
}
