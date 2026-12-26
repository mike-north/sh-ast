---
'sh-ast': minor
---

Pin the Go syntax fork `github.com/mike-north/sh/v3` at `d50d2585712d94d3686198b481979c83cef02cc6` (`shast/v3.14.1`, fork changelog 3.14.10). Fix sh-ast#126 and the remaining case of sh-ast#127. The quoted, heredoc and continuation cases of sh-ast#127 were already fixed by the previous pin.

With `LangZsh`, parameter names can contain non-ASCII letters and digits, as Zsh reads them in a UTF-8 locale with its default options. `$α` and `${α}` are now `ParamExp` nodes, `$aé` names one parameter, and `α=x` is an assignment rather than a command name.

A carriage return outside quotes that is not part of a CRLF line ending is now kept in its word, in every dialect. `p/a\r/q` is one literal, and a lone carriage return between blanks is an argument. It was previously dropped as if it were a blank. The carriage return of an unquoted CRLF line ending is still omitted from values, and those in arithmetic are still ignored. When printing, a word ending in a carriage return gets a backslash before that byte.
