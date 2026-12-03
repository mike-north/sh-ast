---
'sh-ast': minor
---

Pin the Go syntax fork `github.com/mike-north/sh/v3` at `d8e76da2d2d37fbba9c2c847a4f7610033836faa` (`shast/v3.14.1`, fork changelog 3.14.9). Fix sh-ast#141 items 1, 2, 3 and 5.

Zsh function names that require expansion now have a null slot in `FuncDecl.Names` and an unexpanded `Word` at the corresponding index in the new `FuncDecl.NameWords` field. This includes a declaration with a single expanding name. Walking the declaration visits these words and their substitutions before the body.

Bash, mksh and Zsh now report the physical end of a continued `<<-` heredoc closer. Arithmetic comparison, shift and exponentiation operators can span continuations. With `SingleLine`, the printer keeps a heredoc before a statement that followed its closer. The continued Zsh parenthesized word terminated by a semicolon in item 4 still raises a parse error.
