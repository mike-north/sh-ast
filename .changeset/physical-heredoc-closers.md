---
'sh-ast': minor
---

Pin the Go syntax source to [`mike-north/sh@044288b4bfa275875830785d08ff02004fb10e00`](https://github.com/mike-north/sh/commit/044288b4bfa275875830785d08ff02004fb10e00) (`v3.14.2-0.20261202005826-044288b4bfa2`).

- #131: Expose `Redirect.CloseEnd`, the exclusive byte position after a matched heredoc closer. It includes a literal carriage return when the delimiter contains one.
- #133: Parse Zsh parenthesized words after repeated dollar continuations, including command groups and multiple-name function declarations.
- #128: Preserve partial heredoc bodies and Bash EOF warnings, recognize the closer after an empty continuation, and pick up the fork's nested heredoc and delimiter fixes.
- #125: Preserve comment padding and quoted heredoc literal spans, join continued `!=` with a compact arithmetic opener, and correct Zsh braced parameter parsing (items 1, 2's operator, 3, and 7–9).
