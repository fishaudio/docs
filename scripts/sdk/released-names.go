// Prints the exported names of Go files, each with its type, for released.mjs.
// The argument is a JSON file of path to text.
package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
)

type tree = []any
type entry struct {
	Name  string `json:"name"`
	Type  tree   `json:"type,omitempty"`
	Alias string `json:"alias,omitempty"`
}

func typeOf(e ast.Expr) tree {
	switch t := e.(type) {
	case *ast.Ident:
		return tree{t.Name}
	case *ast.SelectorExpr:
		return tree{t.Sel.Name}
	case *ast.StarExpr:
		return tree{"*", typeOf(t.X)}
	case *ast.ArrayType:
		return tree{"[]", typeOf(t.Elt)}
	case *ast.Ellipsis:
		return tree{"...", typeOf(t.Elt)}
	case *ast.MapType:
		return tree{"map", typeOf(t.Key), typeOf(t.Value)}
	case *ast.IndexExpr:
		return append(typeOf(t.X), typeOf(t.Index))
	case *ast.InterfaceType:
		return tree{"interface"}
	case *ast.StructType:
		return tree{"struct"}
	case *ast.BasicLit:
		return tree{"=", t.Value}
	}
	panic(fmt.Sprintf("released-names.go does not know %T", e))
}

func main() {
	text, err := os.ReadFile(os.Args[1])
	files := map[string]string{}
	if err == nil {
		err = json.Unmarshal(text, &files)
	}
	if err != nil {
		panic(err)
	}
	entries := []entry{}
	put := func(name string, t tree) { entries = append(entries, entry{Name: name, Type: t}) }
	values := map[string]ast.Expr{} // of constants
	type constant struct {
		name string
		spec *ast.ValueSpec
	}
	var constants []constant
	for path, source := range files {
		if !strings.HasSuffix(path, ".go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, source, parser.SkipObjectResolution)
		if err != nil {
			panic(err)
		}
		for _, decl := range file.Decls {
			if f, ok := decl.(*ast.FuncDecl); ok {
				name := f.Name.Name
				exported := ast.IsExported(name)
				if f.Recv != nil {
					owner := typeOf(f.Recv.List[0].Type)
					if owner[0] == "*" {
						owner = owner[1].(tree)
					}
					name = owner[0].(string) + "." + name
					exported = exported && ast.IsExported(name)
				}
				if !exported {
					continue
				}
				result := tree{"=>"}
				if f.Type.Results != nil {
					for _, r := range f.Type.Results.List {
						result = append(result, typeOf(r.Type))
					}
				}
				method := tree{"()", result}
				for _, p := range f.Type.Params.List {
					if len(p.Names) == 0 {
						panic(name + ": a parameter without a name")
					}
					for _, n := range p.Names {
						method = append(method, tree{n.Name, typeOf(p.Type)})
					}
				}
				put(name, method)
				continue
			}
			for _, spec := range decl.(*ast.GenDecl).Specs {
				switch s := spec.(type) {
				case *ast.TypeSpec:
					if !ast.IsExported(s.Name.Name) {
						continue
					}
					if s.Assign.IsValid() {
						entries = append(entries, entry{Name: s.Name.Name, Alias: typeOf(s.Type)[0].(string)})
						continue
					}
					put(s.Name.Name, typeOf(s.Type))
					if fields, ok := s.Type.(*ast.StructType); ok {
						for _, f := range fields.Fields.List {
							if len(f.Names) == 0 {
								panic(s.Name.Name + ": an embedded field")
							}
							for _, n := range f.Names {
								if n.IsExported() {
									put(s.Name.Name+"."+n.Name, typeOf(f.Type))
								}
							}
						}
					}
				case *ast.ValueSpec:
					for i, n := range s.Names {
						values[n.Name] = s.Values[i]
						if n.IsExported() {
							constants = append(constants, constant{n.Name, s})
						}
					}
				}
			}
		}
	}
	for _, c := range constants {
		value := values[c.name]
		for {
			other, ok := value.(*ast.Ident)
			if !ok {
				break
			}
			value = values[other.Name]
		}
		shape := tree{"const"}
		if c.spec.Type != nil {
			shape = append(shape, typeOf(c.spec.Type))
		}
		put(c.name, append(shape, typeOf(value)))
	}
	if err := json.NewEncoder(os.Stdout).Encode(entries); err != nil {
		panic(err)
	}
}
