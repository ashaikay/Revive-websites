# REV WEB demonstration source

Ported from the existing five Base44 apps on 18 December 2026. Shared components are the original React components; only the two REV WEB return links were changed to same-origin paths so deploy previews never link those CTAs to the live enquiry form. Each industry retains the original data and theme. The production static HTML and bundled JS/CSS are under `demos/`. Generated using React 19.2.8, lucide-react 0.475.0, esbuild 0.28.1 (automatic JSX, minified, production) and Tailwind preflight. No Base44 runtime, sign-in, datastore, emails, payment or live form submission. Preserve photo credit and demo wording. Rebuild using the documented build script with pinned dependencies. The source is deliberately excluded from the Netlify publication allowlists.

18 December 2026: revised public demo wording in the components and matching generated HTML and JavaScript. Demo-only processing and photo credits remain unchanged.
