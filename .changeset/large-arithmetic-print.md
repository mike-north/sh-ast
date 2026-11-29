---
'sh-ast': patch
---

Reduce CPU and memory use when printing large syntax trees, including arithmetic-heavy lists and long command chains.

Preserve print diagnostics for caller-edited trees and reject spoofed byte lengths stored as data properties. Byte length accessors retain Node's `Buffer.from` behavior.
