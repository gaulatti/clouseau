'use strict';
// Refresh's `updated` push (protected local_review.binding: "diff") in a repository that carries compatibility declarations
// (docs/receipt-compatibility.md): a declaration made stale by the merge is re-pinned in the same push when that is the whole
// repair, every other finding refuses before the push, and a repository without the tooling behaves as before.

