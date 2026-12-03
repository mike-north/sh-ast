---
'sh-ast': minor
---

Pin the maintained Go syntax fork at `mike-north/sh@d491b6a18a0de425930ed8573ed2c749a44daefe` on
`shast/v3.14.1` (fork changelog 3.14.8, Go module `v3.14.2-0.20261202234917-d491b6a18a0d`).

Expose `ArithmExp.RightEnd`, the exclusive byte position after a closing delimiter split
across line continuations. The parser joins continued arithmetic delimiters and operators
and follows each dialect's command substitution fallback (#125).

Preserve declaration syntax when printing Zsh function names ending in `$` (#135), distinguish
continued function headers from bodies on a new line (#137), and retain quoted function name
spellings for printing. The fork also fixes Zsh continued groups, nested length operands,
ANSI-C heredoc closers, and mksh's empty-delimiter heredoc at EOF (#138).
