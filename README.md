<div align="center">

# Anchor

**On-device GPS integrity monitoring & spoofing detection for Android.**

[![Platform](https://img.shields.io/badge/Android-API%2024%E2%80%9335-3DDC84?style=flat-square&logo=android&logoColor=white)](#device--android-15-compatibility)
[![Expo](https://img.shields.io/badge/Expo-SDK%2057-000020?style=flat-square&logo=expo&logoColor=white)](#getting-started)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](#anchorsdk-interface)
[![Kotlin](https://img.shields.io/badge/Kotlin-Native%20GNSS%20%2B%20Net-7F52FF?style=flat-square&logo=kotlin&logoColor=white)](#architecture)
[![On-Device AI](https://img.shields.io/badge/ExecuTorch-Qwen3%20%7C%20Whisper%20%7C%20MPNet-FF6F00?style=flat-square)](#on-device-ai-stack)
[![Tests](https://img.shields.io/badge/Tests-75%20SDK%20%2B%2021%20Demo-00D9A3?style=flat-square)](#test-and-typecheck)

*Seven deterministic physics & network checks · RAIM/FDE safety state machine · 100% offline ExecuTorch AI · Avionics glass-cockpit UI*

[Architecture](#architecture) · [7 Consistency Checks](#the-seven-consistency-checks) · [State Machine](#integrity-state-machine) · [On-Device AI](#on-device-ai-stack) · [Cockpit UI](#demo-app-ui--avionics-glass-cockpit) · [Getting Started](#getting-started)

</div>

---

## Why Anchor?

Civilian GNSS signals (GPS L1 C/A and friends) carry **no cryptographic authentication**. Any receiver locks onto whichever signal is strongest and most self-consistent — meaning a laptop and a \$200 SDR can broadcast a counterfeit constellation and walk a phone to any position, velocity, or time.

Aviation solved this decades ago with **RAIM/FDE** (*Receiver Autonomous Integrity Monitoring / Fault Detection and Exclusion*). **Anchor** re-derives that philosophy for smartphones:

- **Zero cloud, zero mocks:** Everything runs on-device. Safety classification is a pure, synchronous, deterministic function (`SensorWindow → Verdict`).
- **Physical redundancy:** Instead of pseudorange residuals alone, Anchor cross-checks GNSS against the **IMU, barometer, magnetometer, solar position, RF C/N0 correlation, and OS network/VPN state**.
- **AI advises, physics decides:** Type-level enforcement (`explain(verdict: Verdict): Promise<string>`) guarantees the on-device LLM can *describe* a verdict in plain English, never mutate safety state.

---

## Architecture

```mermaid
flowchart TD
    S["1 · SENSORS\nKotlin AnchorGnss (API 24+ C/N0) · Kotlin AnchorNet (VPN)\nLocation @ 1 Hz · Magnetometer + Gyro · Barometer"] --> V["2 · SENSOR VALIDATION\nRaw-stream plausibility · Dropout & rate handling"]
    V --> F["3 · FUSION ESTIMATOR\nComplementary-filter heading · Per-epoch SensorWindow"]
    F --> C["4 · SEVEN CONSISTENCY CHECKS (Pure & Weighted)\nkinematic · cn0 · network · heading · temporal · altitude · environmental"]
    C --> M["5 · RAIM / FDE STATE MACHINE\nTRUSTED · DEGRADED · DENIED · RECOVERING\nCritical pairs + 3-eval recovery debounce"]
    M --> UI["6 · GLASS COCKPIT & ON-DEVICE AI\nStatusStrip · TapeGauges · EventLog · Qwen3-0.6B · Whisper · MPNet"]
```

### Monorepo Layout

| Workspace | Role | Key Stack |
| --- | --- | --- |
| [`packages/anchor-sdk`](packages/anchor-sdk) | **The Engine** — Expo native module (**Android-only**) | Kotlin (`AnchorGnss`, `AnchorNet`), pure TypeScript physics checks, RAIM/FDE state machine, ExecuTorch AI wrappers |
| [`apps/anchor-demo`](apps/anchor-demo) | **The Cockpit** — Expo SDK 57 demo app (`expo-router`) | Avionics UI, PFD tape gauges, real model download progress, voice commands, semantic flight-log search |

> The SDK is a **no-build TypeScript package** (`main: src/index.ts`) — Metro consumes `src/` directly, so edits are live with zero compile lag.

---

## The Seven Consistency Checks

Each check is a **pure, deterministic function** over `SensorWindow` — if required sensors are missing, the check **abstains** rather than guessing.

| # | Check | Weight | What It Detects | Why a Spoofer Trips It |
| --- | --- | --- | --- | --- |
| 1 | **Kinematic** | `0.22` | Impossible motion & teleports (implied vs. reported speed) | Position jumps without physical acceleration |
| 2 | **C/N0 Correlation** | `0.22` | Per-satellite C/N0 residuals moving in lockstep | Real satellites fade independently; one SDR drives all in sync |
| 3 | **Network / VPN** | `0.16` | Active VPN tunnel (`tun`/`tap` or `TRANSPORT_VPN`) | Re-terminates network path; instrument never holds `TRUSTED` on VPN |
| 4 | **Heading** | `0.13` | 3-way disagreement: GPS course vs. fused IMU vs. **Solar Compass** | Spoofer moves GPS bearing, cannot move Earth's magnetic field or the Sun |
| 5 | **Temporal** | `0.09` | Non-monotonic timestamps, jitter, replayed/duplicated epochs | Synthetic generators replay frames or emit irregular cadence |
| 6 | **Altitude** | `0.09` | GNSS altitude divergence from barometric pressure trend | Counterfeit signal imposes arbitrary altitude; barometer tracks real air |
| 7 | **Environmental** | `0.09` | Hard physical sanity bounds (supersonic speed, impossible alt/acc) | Sloppy spoofers violate physical envelopes |

<details>
<summary><strong>Deep-Dive: Solar Compass, NOAA Verification &amp; Check Internals</strong></summary>

- **Solar Compass (`solarCompassHeading`):** Implements **NOAA solar position equations** to compute the sun's azimuth and elevation from UTC time and coordinates. Verified to `0.00000°` across 12 reference test cases (both hemispheres, midnight wrap, near-pole). The sun provides a celestial third vote that no radio attacker can spoof.
- **AnchorNet VPN Probe (`AnchorNetModule.kt`):** Inspects active network interfaces matching `^tun[0-9]+$` / `^tap[0-9]+$` (excluding kernel interfaces like `tunl0`) and `NetworkCapabilities.TRANSPORT_VPN` across **all** networks (split-tunnel safe).
- **AnchorGnss Raw Measurements (`AnchorGnssModule.kt`):** Registers `GnssMeasurementsCallback` (Android API 24+, with API 31+ executor support) to stream per-satellite `svid`, `constellation`, and `cn0DbHz`.
- **Nullability Rules:** Null GPS altitude maps to `NaN` (altitude check abstains cleanly); null accuracy maps to `+Infinity` (fails closed).

</details>

---

## Integrity State Machine

`stepIntegrity(window, machine)` is a deterministic, weighted **RAIM/FDE state machine**. Trust is lost quickly on compound or critical-pair failures and restored only after a sustained clean streak (`RECOVERY_DEBOUNCE = 3` in demo tuning; `10` for production).

```mermaid
stateDiagram-v2
    [*] --> TRUSTED
    TRUSTED --> DEGRADED: 1 non-critical check fails
    TRUSTED --> DENIED: ≥2 checks fail OR critical pair (kinematic+cn0 / kinematic+heading)
    DEGRADED --> TRUSTED: failure clears
    DEGRADED --> DENIED: ≥2 checks fail OR critical pair
    DENIED --> RECOVERING: 3 consecutive clean evaluations
    RECOVERING --> TRUSTED: next clean evaluation
    RECOVERING --> DENIED: any check fails
```

| State | Color | Meaning | Entry Condition |
| --- | --- | --- | --- |
| `TRUSTED` | `#00D9A3` | All checks pass; fix is trustworthy | Initial state or recovery streak complete |
| `DEGRADED` | `#FFB300` | Single non-critical check failing (e.g., VPN active) | Exactly 1 non-critical failure |
| `DENIED` | `#FF3B30` | Fix rejected as unreliable / spoofed | ≥ 2 failures **or** critical pair (`kinematic+cn0`, `kinematic+heading`) |
| `RECOVERING` | `#FFB300` | Provisional trust under observation | `RECOVERY_DEBOUNCE` consecutive clean epochs after `DENIED` |

> **No direct `DENIED → TRUSTED` shortcut:** A flapping spoofer cannot toggle the instrument back to green without riding out the full recovery debounce on fresh sensor epochs.

---

## On-Device AI Stack

All three models run locally via **`react-native-executorch`** on **XNNPACK CPU** (prebuilt AAR — no NDK required) and **lazy-load on first call** with real download progress surfaced in `ModelStatus`.

| Method | Model | Input → Output | Notes |
| --- | --- | --- | --- |
| `explain(verdict)` | **Qwen3-0.6B** (8da4w-quantized) | `Verdict` → 1–2 plain-English sentences | Enforces `ADVISORY_LATENCY_BUDGET_MS = 280 ms` watchdog + `/no_think` |
| `transcribe(audio)` | **whisper-base.en** | `Float32Array` (16 kHz mono PCM) → text | Powers fixed offline voice command set |
| `embed(text)` | **all-mpnet-base-v2** | Text → 768-d vector | Cosine-similarity search over the Flight Log |

<details>
<summary><strong>Interactive Voice Commands &amp; Armed Demo Controls</strong></summary>

### Fixed Offline Voice Commands
| Spoken Command | Action |
| --- | --- |
| `"simulate spoof"` | Arms demo harness and injects a compound spoof attack |
| `"reset"` | Purges staged frames and resets the state machine |
| `"show reason"` | Surfaces the current verdict's plain-language explanation |

### Double-Gated Demo Controls (`demoArmed`)
Live sensors are **never** faked. To demonstrate attacks that require an SDR in hardware, the **DEMO CONTROLS** section (disarmed by default) can stage synthetic attack frames from the latest live fix into the exact same `sdk.evaluate()` pipeline:
- **Scenarios:** `teleport` · `cno` · `altitude` · `heading` · `temporal` · `environmental` · `compound`
- Disarming immediately purges all queued attack frames.

</details>

---

## Demo App UI — Avionics Glass Cockpit

Inspired by an aircraft **Primary Flight Display (PFD)** — dark panels, hairline dividers, zero rounded cards, and single-purpose status colors.

| Section / Component | Role |
| --- | --- |
| **StatusStrip** | Full-width top banner crossfading state colors with haptic feedback on transitions |
| **ModelStatus** | Real ExecuTorch fetcher download progress (`0–100%`), auto-hides once ready |
| **TELEMETRY** | Live lat, lon, altitude, accuracy, speed, bearing, satellites, baro hPa |
| **CHECKS (TapeGauges)** | Vertical scrolling PFD tick gauges with `IBM Plex Mono` (`tabular-nums`) readouts |
| **NETWORK** | Real `AnchorNet` VPN status + IP-vs-GPS geo divergence |
| **FLIGHT LOG (`EventLog`)** | Monospace timestamped state transitions + semantic cosine search |
| **BottomBar** | Persistent mic button + semantic search input + harness controls |

| Design Token | Hex | Reserved For |
| --- | --- | --- |
| `panel-bg` | `#0C1116` | App background |
| `panel-surface` | `#151B21` | Instrument panels |
| `chrome` | `#3A434D` | Hairlines & inactive bezels |
| `trusted` | `#00D9A3` | `TRUSTED` state only |
| `caution` | `#FFB300` | `DEGRADED` & `RECOVERING` |
| `denied` | `#FF3B30` | `DENIED` state only |

---

## Evolution: PoC → Full Build

<details>
<summary><strong>Compare Original Python PoC vs. Full Android Build</strong></summary>

| Aspect | PoC (`Anchor---PoC`) | Full Build (`anchor-sdk` + `anchor-demo`) |
| --- | --- | --- |
| **Language** | Python 3.10+ | TypeScript (strict) + Kotlin (Android) |
| **Platform** | Desktop / offline simulation | Android API 24–35 (Expo SDK 57) |
| **Checks** | 6 pure Python functions | 7 checks (+ `cn0Check` & `networkCheck`) |
| **State Machine** | None | Weighted RAIM/FDE with critical pairs & debounce |
| **On-Device AI** | None | Qwen3-0.6B + Whisper-base.en + all-mpnet-base-v2 |
| **UI** | CLI / examples | Avionics glass cockpit with PFD tape gauges |
| **Testing** | Pytest | Jest (`75` SDK tests + `21` Demo tests) |

</details>

---

## Getting Started

### Prerequisites

- **Node.js v24+** & **npm** (workspaces monorepo — do not use yarn/pnpm)
- **Physical Android device (API 24+)** — raw GNSS measurements require real radio hardware
- **Expo account** (for EAS cloud builds) or local Android SDK + JDK for Gradle builds

### 1. Install Dependencies

```bash
git clone https://github.com/Kesicode/PinPoint.git
cd PinPoint
npm install
```

### 2. Build & Run

<details open>
<summary><strong>Option A: EAS Cloud Build (Recommended — No Local SDK Needed)</strong></summary>

```bash
cd apps/anchor-demo
npx eas login
npx eas build --profile development --platform android
# Install the resulting APK on your Android device, then:
npx expo start --dev-client
```

</details>

<details>
<summary><strong>Option B: Local Android Release APK (Gradle)</strong></summary>

```bash
cd apps/anchor-demo/android
./gradlew assembleRelease
# Output: apps/anchor-demo/android/app/build/outputs/apk/release/app-release.apk
```

</details>

### 3. Test and Typecheck

```bash
# SDK unit tests (75 tests) + typecheck
cd packages/anchor-sdk
npx tsc --noEmit
npx jest

# Demo app tests (21 tests) + typecheck
cd ../../apps/anchor-demo
npx tsc --noEmit
npx jest
```

---

## Device & Android 15 Compatibility

Tested and configured for **Android 15 (API 35)** devices (including **iQOO 15 / OriginOS**):
- `edgeToEdgeLayoutEnabled: true` with `SafeAreaProvider` / `useSafeAreaInsets`
- `FOREGROUND_SERVICE_LOCATION` & `ACCESS_NETWORK_STATE` declared for API 34–35+
- `minSdkVersion 24` · `targetSdkVersion 35` · `compileSdkVersion 35`

---

## AnchorSDK Interface

<details>
<summary><strong>Expand TypeScript SDK Usage &amp; Exports</strong></summary>

```ts
import { createAnchorSDK } from 'anchor-sdk';

const anchor = createAnchorSDK();

// Safety path — pure, synchronous, deterministic
const verdict: Verdict = anchor.evaluate(sensorWindow);

// Advisory path — async, lazy-loaded, fully on-device (ExecuTorch / XNNPACK)
const explanation = await anchor.explain(verdict);
const transcript  = await anchor.transcribe(pcmF32);
const vector      = await anchor.embed('signal looked synthetic');
```

**Exports:**
- **Factory & Provider:** `createAnchorSDK`, `AnchorProvider`
- **Sensor Hooks:** `useLocationStream`, `useImuStream`, `useBarometerStream`, `useGnssMeasurements`
- **Native Bridges:** `AnchorGnss`, `AnchorNet`
- **Pure Evaluators:** `stepIntegrity`, `evaluateIntegrity`, `solarCompassHeading`, and all 7 check functions
- **Types:** `IntegrityState`, `CheckId`, `CheckResult`, `Fix`, `ImuSample`, `BaroSample`, `SatelliteMeasurement`, `GnssMeasurementSample`, `NetworkSignal`, `SensorWindow`, `Verdict`, `AnchorSDK`

</details>

---

## License

Package manifests declare **MIT** (`packages/anchor-sdk/LICENSE`, `apps/anchor-demo/LICENSE`).
