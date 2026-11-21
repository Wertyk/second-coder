# Third-party notices

This inventory lists direct dependencies from [package.json](package.json) and [analysis/pyproject.toml](analysis/pyproject.toml), using the installed distributions’ license metadata. The [pnpm lockfile](pnpm-lock.yaml) and [uv lockfile](analysis/uv.lock) record resolved dependencies. Each upstream distribution carries its own license terms.

## JavaScript dependencies

| Package | Version | License |
| --- | --- | --- |
| @fontsource-variable/inter | 5.3.0 | [SIL OFL 1.1](public/licenses/fonts/inter-OFL.txt) |
| @fontsource-variable/jetbrains-mono | 5.3.0 | [SIL OFL 1.1](public/licenses/fonts/jetbrains-mono-OFL.txt) |
| @fontsource-variable/space-grotesk | 5.3.0 | [SIL OFL 1.1](public/licenses/fonts/space-grotesk-OFL.txt) |
| @radix-ui/react-slot | 1.5.0 | MIT |
| @tailwindcss/vite | 4.3.5 | MIT |
| class-variance-authority | 0.7.1 | Apache-2.0 |
| clsx | 2.1.1 | MIT |
| dexie | 4.4.7 | Apache-2.0 |
| firebase | 13.4.0 | Apache-2.0 |
| lucide-react | 1.75.0 | ISC |
| papaparse | 5.7.1 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| react-router | 8.5.2 | MIT |
| tailwind-merge | 3.7.0 | MIT |
| tailwindcss | 4.3.5 | MIT |
| zod | 4.6.7 | MIT |
| zustand | 5.1.0 | MIT |

## JavaScript development dependencies

| Package | Version | License |
| --- | --- | --- |
| @axe-core/playwright | 4.14.0 | MPL-2.0 |
| @firebase/rules-unit-testing | 6.0.0 | Apache-2.0 |
| @playwright/test | 1.65.1 | Apache-2.0 |
| @testing-library/jest-dom | 7.0.1 | MIT |
| @testing-library/react | 16.3.3 | MIT |
| @testing-library/user-event | 14.6.12 | MIT |
| @types/node | 26.6.6 | MIT |
| @types/papaparse | 5.5.2 | MIT |
| @types/react | 19.3.0 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @vitejs/plugin-react | 6.3.0 | MIT |
| dependency-cruiser | 18.8.0 | MIT |
| eslint | 10.15.0 | MIT |
| eslint-plugin-react-hooks | 7.1.1 | MIT |
| fake-indexeddb | 6.2.8 | Apache-2.0 |
| firebase-tools | 15.36.0 | MIT |
| happy-dom | 21.0.4 | MIT |
| typescript | 6.0.3 | Apache-2.0 |
| typescript-eslint | 8.73.0 | MIT |
| typescript-native (alias of typescript) | 7.0.2 | Apache-2.0 |
| vite | 8.3.8 | MIT |
| vitest | 5.1.1 | MIT |

## Python dependencies

| Distribution | Version | License | Use |
| --- | --- | --- | --- |
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | Analysis |
| pandas | 3.1.1 | BSD-3-Clause | Analysis |
| scikit-learn | 1.9.1 | BSD-3-Clause | Analysis |
| jupyter | 1.1.1 | BSD-3-Clause | Analysis development |
| nbconvert | 7.17.2 | BSD-3-Clause | Analysis development |
| pytest | 9.2.0 | MIT | Analysis development |

NumPy's license expression includes bundled third-party code declared in its wheel metadata. Jupyter and nbconvert use the BSD 3-Clause license in their distribution license files.

## Source included in this repository

The UI primitives are based on the MIT-licensed shadcn/ui components. [Upstream license](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md)

## Dexie.js notice

```text
Dexie.js

Copyright (c) 2014-2017 David Fahlander

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
