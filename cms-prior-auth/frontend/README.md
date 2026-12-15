# PriorAuthIQ web console

React 19 + TypeScript + Vite, React Router, Framer Motion, Three.js (React Three Fiber, lazy-loaded).

```bash
npm install
npm run dev        # http://localhost:5173, expects the API at http://localhost:8000
npm run build      # type-check + production build
npm run lint
```

Set `VITE_API_BASE_URL` to point at a different API origin.

See [`../docs/UI_REDESIGN_NOTES.md`](../docs/UI_REDESIGN_NOTES.md) for architecture, the old→new feature map and the backend gaps (notably: the API has no authentication, so the in-app session is a local identity label and not a security boundary).

`legacy/` holds the previous single-file UI for reference; it is not part of the build.
