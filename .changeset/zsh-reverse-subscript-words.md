---
'sh-ast': minor
---

Pin the maintained Go syntax fork at `b11219fe1b65f309a4cbe86801b001f347c1f82d` (based on mvdan/sh v3.14.1). Zsh reverse-subscript patterns now expose ordinary word parts in `FlagsArithm.X`. Traversal reaches command, parameter, and process substitutions inside these patterns, so consumers that collect command sites can see additional `CallExpr` nodes.

`Redirect.ClosePos` reports the byte position of a heredoc's closing word when present. This pin also fixes heredoc delimiter handling, preserves carriage returns after backslashes and in literal delimiters, and recognizes more backslash-newline continuations in parameter expansions.
