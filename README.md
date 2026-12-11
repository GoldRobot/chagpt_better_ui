# ChatGPT Better UI

A standalone Tampermonkey userscript for ChatGPT, including Work mode.

Current version: **1.1.22**.

Keyboard behavior is controlled by ChatGPT's own Enter-key setting. The script
no longer remaps Enter or sending shortcuts.

## Features

- Links in assistant and user messages have a permanent underline and a soft background derived from their current text color, with stronger hover and keyboard-focus effects. For Work links with colored inline mentions, the highlight is applied to the inner text element so it uses the visible accent color instead of the anchor's neutral color.
- Citation links receive the same treatment while preserving their chip padding, including citations containing inline mentions. Styles apply automatically to newly rendered messages and chat switches. File references rendered as ordinary message links are included; specialized file widgets are not yet verified.
- Compact session and weekly allowance gauges replace the native Usage circle at the bottom of the sidebar. Nothing is inserted above the chat composer.
- The script recognizes the five-hour Session and seven-day Weekly limits by duration. Accounts reporting only a weekly limit show only Weekly.
- Expanded sidebars show full labels and countdowns; collapsed rails show compact `S`/`W` percentage gauges with details on hover. Both layouts stack the windows vertically to fit the sidebar.
- Each gauge fills across its entire frame according to the percentage remaining.
- Reset countdowns appear in the headings, such as `Session · 2h 20m`.
- Clicking a gauge opens ChatGPT's existing Usage menu, including its Manage usage action.
- Its accessible description and tooltip match the gauges. The latest native descriptions and titles are restored when the replacement is removed.
- The original circle remains available while initial data is loading or unreadable. If no native sidebar Usage control is found, the script does not add gauges elsewhere.
- Usage refreshes while the sidebar control and tab are visible and the browser is online. The script reuses app readings for up to a minute and fetches overdue data when returning to the tab.
- Canceled app requests do not count as failures. A failed retry cannot invalidate a pending successful reading. Server `Retry-After` deadlines apply to automatic polls even when intervening app requests finish.
- Gauges follow the visible Usage button through sidebar resizing, hiding and opacity transitions. The script skips unrelated chat content when locating the sidebar.
- An opaque, theme-aware background keeps text behind the gauges from showing through.

## Installation

1. Install Tampermonkey in Firefox if it is not already installed.
2. Open [`chatgpt-better-ui.user.js`](./chatgpt-better-ui.user.js) and copy the complete file contents.
3. In Tampermonkey, choose **Create a new script**.
4. Replace the template with the copied code and save.
5. Disable older copies of this script, then reload ChatGPT.

Use ChatGPT's own setting to choose whether Enter sends or inserts a newline.
After updating from 1.1.19 or earlier, reload open ChatGPT tabs to remove the old
keyboard handlers.

No build process, npm installation, or unsigned Firefox add-on settings are needed.
Tampermonkey retains the script across browser restarts.

## Automatic updates

The userscript's `@updateURL` and `@downloadURL` point to the script on this
repository's `master` branch. Tampermonkey can check its `@version` and download
newer versions according to the script manager's update settings.

Install or reinstall once from the [direct Raw install/update link](https://raw.githubusercontent.com/GoldRobot/chagpt_better_ui/master/chatgpt-better-ui.user.js)
so Tampermonkey records the current source and metadata. The script uses the same
stable `raw.githubusercontent.com/OWNER/REPOSITORY/BRANCH/FILE.user.js` URL for
both update checks and downloads, without a GitHub-domain redirect.

The legacy `@name` and `@namespace` are retained for existing Tampermonkey
installations and updates; the script no longer changes keyboard behavior.

The repository is public; no GitHub login or access token is required.
Future releases must increase `@version`. Enable update checks and automatic
installation in Tampermonkey according to your preferred schedule.

Changing this repository does not change an installed copy's saved update URL
until that copy is updated or reinstalled. If updates still fail after reinstalling,
check the script's update/download URL overrides and whether update checks and
automatic installation are enabled. A locally modified script may also require
confirming a manual update. Raw responses can be cached, so an immediate check
can briefly return an older version.

## Usage data

The gauges read ChatGPT's existing `/backend-api/wham/usage` endpoint. They use the
primary and secondary usage windows reported by the service, rather than counting
messages or estimating consumption.

The script observes same-origin ChatGPT requests and reuses the current session's
authorization and account headers in memory to fetch usage. These headers, account
identifiers, and usage readings are not written to persistent storage or sent to
another host. No account credentials are embedded in the repository.

An explicit account switch clears the previous gauges. If an app request omits
the account header, the script validates its usage data before accepting a
different account. A slow request gets up to 15 seconds before an automatic
refresh can proceed. The script keeps each request's authorization separate
from the previous account ID. It skips observing one-use header iterators.

The native circle stays visible until a readable allowance arrives. After that,
a failed refresh keeps the last reading with a status. A partially readable
response can show an em dash for the unavailable window.

At reset time the affected percentage clears, even if a refresh is pending or
the browser is offline. The script accepts absolute reset times up to one window
ahead, with a minute of clock tolerance. It falls back to a valid relative time
and omits the countdown if both timestamps are unusable.

## Limitations

This is an unofficial customization. ChatGPT's page structure and internal usage
endpoint can change and may require script updates. Gauges depend on the page
supplying a valid signed-in session. They describe Work/Codex allowance, rather
than separate regular-chat model limits.

The sidebar integration uses the English `Usage` menu button within
`#app-shell-sidebar`, based on the supplied page markup. Localized labels or a
different sidebar implementation may need selector updates. Native popup behavior
is retained; the replacement's hover details use a standard browser title.

## Development

The installed script has no external runtime dependencies or build step.
Use Node.js 24.15 or later in the Node 24 line, or another version listed in
`package.json`. Run these commands from the repository directory.

```sh
npm ci
npm run check
npm test
```

`npm run check` checks syntax, runs ESLint on the userscript and tests, and
type-checks the JavaScript userscript with TypeScript. `npm run coverage` runs
the tests with a coverage report for the userscript.

The regression suite executes the complete userscript against synthetic pages,
mock responses, and a deterministic clock. It covers response ordering, account
changes, Plus/Pro limits, invalid data, background/offline behavior, retries,
sidebar replacement/visibility, viewport/container resizing, native menu handling,
accessible descriptions and tooltip restoration, invalid reset timestamps,
chat switching, message-subtree search avoidance, keyboard event passthrough, and
link selector coverage. It makes no real ChatGPT API requests and contains no
captured account data. jsdom does not provide browser layout: visibility is
modeled in the harness, so native editor behavior and appearance need the manual
Firefox check below.

After an edit, run the checks and increase `@version` before publishing. Install
from the direct Raw link so automatic updates keep working. A manually edited
Tampermonkey copy may require confirming an overwrite.

### Firefox smoke check

1. In regular chat and Work, verify Enter follows the selected ChatGPT setting.
   Check both newline and send settings, and confirm shortcuts and IME composition
   keep the site's native behavior.
2. Expand, collapse, and resize the sidebar. Confirm the gauges replace the Usage circle
   and clicking them opens the native usage popup. Switch between chats and the
   file viewer; confirm no gauges appear above the composer.
3. Check session/weekly or weekly-only readings against the usage dashboard.
4. Hide the tab or go offline, then return/reconnect; confirm automatic recovery.
5. Check ordinary links, user-message links, and citations in light/dark themes,
   including hover and keyboard focus. Specialized file widgets remain unverified.

Versions through 1.1.19 included keyboard handling originally inspired by
[namulab/enter-newline-for-ai](https://github.com/namulab/enter-newline-for-ai),
whose Firefox release declares the MIT License. That handler was removed in
1.1.20 in favor of ChatGPT's native setting. The Work integration and gauges
were adapted for this project. See [LICENSE](./LICENSE).


