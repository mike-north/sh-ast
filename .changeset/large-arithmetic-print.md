---
'sh-ast': patch
---

Reduce CPU and memory use when printing large syntax trees, including arithmetic-heavy lists and long command chains.

Preserve print diagnostics for caller-edited trees and reject byte views whose reported length differs from their actual size.
