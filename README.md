# Glucose Surveillance

A Dexcom G7 glucose monitor for the [TRMNL](https://trmnl.com) e-ink display, drawn as an
Evangelion-style command console. One private plugin, nothing to host: TRMNL itself logs in
to Dexcom Share on every refresh and draws the screen.

![In range and steady](preview/nominal.png)

| | |
|---|---|
| **Rising fast** — trend hexagon fills ![Rising fast](preview/rising_fast.png) | **High** — status plate inverts ![High](preview/high.png) |
| **Urgent low** — the whole reading panel inverts ![Urgent low](preview/urgent_low.png) | **Signal lost** — numerals go hollow ![Signal lost](preview/stale.png) |
| **mmol/L** ![mmol/L](preview/mmol.png) | **Login rejected** ![Auth failure](preview/auth.png) |

These are the actual frames: each is rendered from mock Dexcom data through TRMNL's framework in
Firefox and reduced to 1-bit, the way the panel receives it. Every state is in [`preview/`](preview).

The design is original and built for the panel: 800×480, pure black and white, no grey to
dither. The numerals are seven-segment shapes drawn in SVG, the fonts are embedded subsets,
and nothing depends on JavaScript or a font server at render time. The visual language
borrows from [ff.bio's Evangelion UI](https://www.ff.bio/ui/evangelion).

## Status

The Dexcom logic is tested against a mock of the Share service, and the screen is rendered locally
through TRMNL's own framework. It has not yet been run on TRMNL's hosted renderer or against a live
Dexcom account.

## Install

**In the Dexcom G7 app first:** turn on **Share** and invite at least one follower (it can be
yourself at another address). Dexcom only publishes readings to Share once a follower exists.

1. Download `glucose-surveillance.zip` from the
   [latest release](https://github.com/coreyschulz/trmnl_dexcom_ui_eva/releases/latest), then on
   trmnl.com go to **Plugins → Private Plugin → Import new** and choose it. Private plugins need a
   Developer edition device or a BYOD licence. (To build the zip yourself: `npm run build`, which
   needs only Node and `zip`.)
2. Open the new plugin's settings and fill in the form:
   - **Dexcom username / password** — the account that wears the sensor, not a follower's.
   - **Region**, **Units**, and thresholds if you want something other than 70 / 180 / 55 / 250 mg/dL.
3. Set the plugin's **refresh rate** to the fastest option offered (it imports at 15 minutes;
   choose 5 if your plan lists it), save, then click **Force Refresh**.
4. For an always-on glucose display, on the **device** settings set its refresh rate to 5 minutes,
   and make this plugin the only item in the device's **playlist**.

A 5-minute device refresh uses the battery about three times as fast as the 15-minute default; for a permanent display, leave it on USB power.

## What the screen shows

- **Current value** with trend arrow, change since the previous reading, and the time of that
  reading (`CONTACT`). The time is the thing to check: e-ink keeps showing a frame until the next
  one arrives.
- **Three-hour graph** with the target band dotted, out-of-range points hollow, gaps left as gaps.
- **Status plate** and `CODE`:

| Code | State | What changes |
|---|---|---|
| 100 | Nominal 正常 | calm, outlined |
| 210 / 310 | High / Low | status plate inverts with hazard stripes |
| 220 / 320 | Very high / Urgent low | the whole reading panel inverts as well |
| 410 | Signal lost 信号途絶 | no reading for 15+ min: numerals go hollow, `SILENT` shows the gap |
| 420 | No data | Dexcom has nothing for the last 24 h |
| 510 | Auth failure | Dexcom rejected the login; retried only every 20 min so the account is not locked |
| 520 | Link failure | Dexcom unreachable; the last reading stays up with a header notice, and goes hollow once it is 15 min old |
| 900 | Setup required | no credentials entered yet |

- **24-hour summary**: time in range, average, share below and above, lowest–highest, and a
  strip of half-hour means.

## How fresh is it

The G7 publishes a reading every 5 minutes. TRMNL renders the plugin on its own refresh rate,
and the device fetches on the device's. With both at 5 minutes the number on the panel is
usually under 10 minutes old; at the 15-minute defaults it can be 20 or more. This is an ambient
display. **It is not a medical device** — make treatment decisions from the Dexcom app or receiver,
and keep their alarms on.

## How it works

| File | Role |
|---|---|
| `src/transform.js` | TRMNL Serverless function (Node). Dexcom Share login, session reuse via saved state, readings → the variables the template draws. |
| `src/full.liquid` | The screen: one inline SVG positioned by Liquid arithmetic. |
| `src/shared.liquid` | Generated: embedded font subsets, seven-segment glyphs, hazard and dot patterns. |
| `src/settings.yml` | Plugin settings and the form fields. |

Dexcom has no public real-time API; this uses the Dexcom Share service, the
same one [pydexcom](https://github.com/gagebenne/pydexcom) and Nightscout rely on. It is
unofficial and could change. Your Dexcom password is stored in the plugin's form on TRMNL and
sent only to Dexcom.

## Working on it

```sh
npm install && npx playwright install firefox
npm test              # transform against a mock Dexcom
npm run preview       # every scenario -> preview/*.png, rendered as TRMNL does (Firefox, 1-bit)
npm run preview -- low stale      # just these
npm run live          # the real transform against your real Dexcom account -> preview/live.png
npm run screen        # the frame TRMNL is serving your device right now -> preview/device.png
npm run fonts         # regenerate src/shared.liquid after adding kanji or text
npm run build         # dist/glucose-surveillance.zip
```

`npm run live` and `npm run screen` read `.env` (copy `.env.example`; it is git-ignored).
Scenarios live in `tools/scenarios.mjs`. The `src/` layout is the one
[trmnlp](https://github.com/usetrmnl/trmnlp) expects.

## Credits

Fonts, embedded as subsets under the SIL Open Font License: Barlow Condensed, Shippori Mincho B1,
DotGothic16.
