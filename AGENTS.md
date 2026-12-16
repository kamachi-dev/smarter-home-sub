# Custom Repository & Agent Rules

## System Ecosystem & Repository Context
- **`smarter-home`**: The core backend/server and web application frontend repository.
- **`smarter-home-pi`**: The dedicated Raspberry Pi edge controller / hardware daemon repository.
- **`smarter-home-sub`**: The distributed sub-controller / GPIO & IP sensor daemon repository.

All agents working on `smarter-home-sub` must strictly adhere to the following rules:

### 1. Latest Commit Log Rule (`latest.commit.txt`)
- **Rule**: Whenever any changes, new files, or modifications are made to the repository, the agent **must** update [latest.commit.txt](file:///c:/Documents/Development/Repositories/smarter-home-sub/latest.commit.txt) in the repository root directory based on the uncommitted files and current diffs.
- **Format**: The file must be properly formatted for direct use with `git commit -F latest.commit.txt`:
  - A clear, conventional commit subject line (e.g. `feat(sensors): ...`, `chore(test): ...`).
  - Followed by a blank line.
  - Followed by a detailed bulleted list of changes and components touched.

### 2. File Length & Splitting Rule
- **Rule**: All source code files must be kept concise. If any file exceeds 500 lines of code, it **must** be split into modular modules or smaller components.

### 3. Hardware Abstraction & Emulation Rule
- **Rule**: All hardware integrations (`GpioAdapter`, `CarrierIrTransmitter`) must provide graceful software fallback / simulation modes (`GpioAdapter.isSimulatedMode()`) so development and testing proceed safely without toggling real relays or IR emitters.

### 4. Type Safety & Verification Pipeline
- **Typecheck**: Validate TypeScript safety with `npm run typecheck` (`tsc --noEmit`).
- **Software vs. Hardware Test Separation**: Tests are divided into **Software Tests** (`app/test/**/*.test.*`, excluding `*.hardware.test.*` and `app/test/hardware/**`) and **Hardware Tests** (`*.hardware.test.*` and `app/test/hardware/**`).
- **Software-First Default**: When running verification, always default to **software-only tests first** (`npm test` / `npm run test:software`), which enforce `SIMULATE_HARDWARE=true`, `FORCE_SIMULATION=true`, and `HARDWARE_TESTS=false` so real-world relays and switches are never accidentally actuated.
- **Opt-In Hardware Verification**: Only run `npm run test:hardware` (or `npm run test:all`) when explicitly requested or when intentionally validating connected physical hardware.
