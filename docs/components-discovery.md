```text
+------------------------+
| Open DevTools panel    |
+-----------+------------+
            |
            v
+------------------------+
| Load runtime.js        |
| into inspected page    |
+-----------+------------+
            |
            v
+------------------------+
| Discover candidate DOM |
| containers             |
+-----------+------------+
            |
            v
+-------------------------------+
| inspectContainer(el):         |
| read el._vnode and            |
| el.__vue_app__                |
+---------------+---------------+
                |
                v
       +--------------------+
       | Vue runtime found? |
       +------+-------+-----+
              |       |
             no      yes
              |       |
              v       v
 +----------------+  +--------------------------+
 | Report no Vue  |  | Resolve app and root     |
 | app found      |  | component instance       |
 +----------------+  +------------+-------------+
                                  |
                                  v
                     +--------------------------+
                     | Walk component instances |
                     | and VNode subtrees       |
                     +------------+-------------+
                                  |
                  +---------------+----------------+
                  |                                |
                  v                                v
       +----------------------+       +----------------------+
       | Build component tree |       | Map DOM nodes to     |
       | and component names  |       | owning components    |
       +----------+-----------+       +----------+-----------+
                  |                              |
                  v                              v
       +----------------------+       +----------------------+
       | Read props, attrs,    |       | Resolve selected DOM |
       | setup state, data     |       | node to component   |
       +----------+-----------+       +----------+-----------+
                  |                              |
                  +---------------+--------------+
                                  |
                                  v
                     +--------------------------+
                     | Serialize and redact    |
                     | values; return JSON     |
                     | to the DevTools panel   |
                     +--------------------------+

Production caveats:
  - Component names or file metadata may be missing or minified.
  - Inline templates may hide setup bindings.
  - The extension reads live runtime data; it does not reconstruct .vue source.
```