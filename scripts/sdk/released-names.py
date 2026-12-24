"""Prints the public names of Python files, each with its type, for released.mjs.

The argument is a JSON file of path to text.
"""

import ast
import json
import sys

entries = []


def put(name, shape):
    entries.append({"name": name, "type": shape})


def type_of(node):
    if isinstance(node, ast.Constant):
        return ["null"] if node.value is None else ["=", json.dumps(node.value)]
    if isinstance(node, ast.Name):
        return [node.id]
    if isinstance(node, ast.Attribute):
        return [node.attr]
    if isinstance(node, ast.Subscript):
        base = type_of(node.value)[0]
        inner = node.slice.elts if isinstance(node.slice, ast.Tuple) else [node.slice]
        if base == "Annotated":
            return type_of(inner[0])
        args = [type_of(n) for n in inner]
        if base == "Optional":
            return ["|", *args, ["null"]]
        return ["|", *args] if base in ("Union", "Literal") else [base, *args]
    raise SystemExit(f"released-names.py does not know {ast.dump(node)[:200]}")


def method(owner, node):
    args = node.args
    needed = []
    for arg, default in zip(args.kwonlyargs, args.kw_defaults):
        put(
            f"{owner}.{node.name}({arg.arg})",
            ["required" if default is None else "optional", type_of(arg.annotation)],
        )
        if default is None:
            needed.append([arg.arg])
    # Keywords have no order; the arguments before them do.
    needed.sort()
    put(
        f"{owner}.{node.name}",
        [
            "()",
            ["=>", type_of(node.returns)],
            *([a.arg, type_of(a.annotation)] for a in args.args[1:]),
            *([["keywords", *needed]] if needed else []),
        ],
    )


def class_(node):
    put(node.name, ["class", *(type_of(b) for b in node.bases)])
    for part in node.body:
        if isinstance(part, ast.AnnAssign):
            put(f"{node.name}.{part.target.id}", type_of(part.annotation))
        elif isinstance(part, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if part.name == "__init__":
                for line in part.body:
                    if isinstance(line, ast.Assign) and isinstance(line.value, ast.Call):
                        put(f"{node.name}.{line.targets[0].attr}", type_of(line.value.func))
            elif not part.name.startswith("_"):
                method(node.name, part)


with open(sys.argv[1], encoding="utf-8") as source:
    files = json.load(source)
for path, text in files.items():
    if not path.endswith(".py"):
        continue
    package = path.endswith("/__init__.py") and ".".join(path.split("/")[1:-1])
    for node in ast.parse(text).body:
        if isinstance(node, ast.ClassDef):
            class_(node)
        elif isinstance(node, ast.Assign) and node.targets[0].id != "__all__":
            name = node.targets[0].id
            if isinstance(node.value, ast.Name):
                entries.append({"name": name, "alias": node.value.id})
            else:
                put(name, type_of(node.value))
        elif isinstance(node, ast.ImportFrom) and package and node.level:
            for name in node.names:
                put(f"{package}.{name.name}", ["import"])
print(json.dumps(entries))
