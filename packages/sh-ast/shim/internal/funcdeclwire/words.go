// Package funcdeclwire bridges the selected fork's Zsh function name spellings.
package funcdeclwire

import (
	"reflect"

	"mvdan.cc/sh/v3/syntax"
)

// Key matches the field spelling used by the fork’s typed JSON codec.
const Key = "NameWords"

var FuncDecl = reflect.TypeFor[syntax.FuncDecl]()

var nameWordsIndex = func() int {
	field, ok := FuncDecl.FieldByName("nameWords")
	if !ok || field.IsExported() || field.Type != reflect.TypeFor[[]*syntax.Word]() {
		panic("unsupported syntax.FuncDecl name metadata")
	}
	return field.Index[0]
}()

func IsNameWordsField(typ reflect.Type, index int) bool {
	return typ == FuncDecl && index == nameWordsIndex
}

// Words returns an addressable view of the fork's private source-word slice.
// Keep its original Go bytes and positions through the faithful codec. The
// fork's typed JSON path also preserves this field but omits zero values and
// cannot round-trip arbitrary Go strings.
func Words(decl reflect.Value) reflect.Value {
	if !decl.CanAddr() {
		copy := reflect.New(FuncDecl).Elem()
		copy.Set(decl)
		decl = copy
	}
	field := decl.Field(nameWordsIndex)
	return reflect.NewAt(field.Type(), field.Addr().UnsafePointer()).Elem()
}
