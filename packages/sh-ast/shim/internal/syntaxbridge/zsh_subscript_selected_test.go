package syntaxbridge

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"mvdan.cc/sh/v3/syntax"
)

func TestSelectedZshPatternRepresentation(t *testing.T) {
	for _, test := range []struct {
		pattern string
		part    syntax.WordPart
		end     uint
	}{
		{"$(printf foo)", &syntax.CmdSubst{}, 38},
		{"${b[1]}", &syntax.ParamExp{}, 32},
		{"<(printf foo)", &syntax.ProcSubst{}, 38},
		{"foo[0-9]", &syntax.Lit{}, 33},
	} {
		t.Run(test.pattern, func(t *testing.T) {
			source := "echo é🐚中é ${a[(r)" + test.pattern + "]}\n"
			file, err := syntax.NewParser(syntax.Variant(syntax.LangZsh)).Parse(strings.NewReader(source), "pattern.sh")
			if err != nil {
				t.Fatal(err)
			}
			result := response(t, "parse", source, `{"Variant":16,"Filename":"pattern.sh"}`)
			actual := fileFromResponse(t, result)
			if !reflect.DeepEqual(file, actual) {
				t.Fatal("bridge changed selected pattern records")
			}
			var index *syntax.FlagsArithm
			syntax.Walk(actual, func(node syntax.Node) bool {
				if flags, ok := node.(*syntax.FlagsArithm); ok {
					index = flags
				}
				return true
			})
			if index == nil {
				t.Fatal("missing reverse-subscript index")
			}
			word, ok := index.X.(*syntax.Word)
			if !ok || len(word.Parts) != 1 {
				t.Fatalf("pattern = %#v, want a Word with one part", index.X)
			}
			part := word.Parts[0]
			if reflect.TypeOf(part) != reflect.TypeOf(test.part) {
				t.Fatalf("pattern part = %T, want %T", part, test.part)
			}
			if part.Pos().Offset() != 25 || part.End().Offset() != test.end {
				t.Fatalf("pattern part byte bounds = %d:%d, want 25:%d", part.Pos().Offset(), part.End().Offset(), test.end)
			}
		})
	}
}

func TestSelectedZshPatternSpendsRecursiveWork(t *testing.T) {
	source := "echo ${a[(r)" + strings.Repeat("$(", 200) + "printf foo" + strings.Repeat(")", 200) + "]}"
	for _, operation := range []string{"parse", "parse-with-positions"} {
		for _, options := range []string{`{"Variant":16}`, `{"Variant":16,"RecoverErrors":100000}`} {
			result := response(t, operation, source, options)
			failure, ok := result["Error"].(map[string]any)
			if len(result) != 1 || !ok || failure["Kind"] != "ParseDepthError" ||
				failure["MaxDepth"] != json.Number("128") || failure["Depth"] != json.Number("129") {
				t.Fatalf("expected a typed resource refusal without a partial result, response keys=%v, error=%v", resultKeys(result), failure)
			}
			later := response(t, operation, "echo ${a[(r)$(printf foo)]}", options)
			if later["Error"] != nil || later["File"] == nil {
				t.Fatal("resource refusal changed subsequent parser behavior")
			}
		}
	}
}
