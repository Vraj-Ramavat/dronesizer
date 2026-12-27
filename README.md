# DroneSizer: agentic drone build planner

DroneSizer checks a multirotor build (motors, props, ESCs, battery, frame and payload) and
finds builds that meet a thrust-to-weight target, ranked by hover time. For every motor in
its catalog, the numbers come from the maker's own published thrust test table, with the
source page linked. Anything else is marked as an estimate from a model fitted on those
same tables.

It is an open agentic website (Open Agentic Web MVP Profile 0.3):

- **Page:** two forms, Check a build and Find a build, a table of tested motors and the
  method, all run in the browser.
- **Assistant:** a two-agent network (`drone_build_planner` front agent and
  `propulsion_sizer` specialist) that runs in the visitor's browser on their own AI key.
- **Agent network for other sites:** `https://<your-site>/drone_build_planner`. Its
  action bridge shares four read-only tools with every site.
- **MCP server:** `https://<your-site>/api/mcp` (also `/mcp`), stateless Streamable HTTP,
  read-only, no key, with `list_motors`, `check_build`, `suggest_builds` and
  `get_method_notes`.

The page, the agents, the bridge and the MCP server all call one engine,
`site/js/engine.js`, so every caller gets the same answer.

## What the numbers are

| Number | Basis |
| --- | --- |
| Hover power, current, throttle | Interpolated between the two nearest rows of the maker's test table (power on a log-log scale) |
| Max thrust | The table's top row, scaled to your pack's nominal voltage (thrust by voltage squared) and air density |
| Custom motor | Thrust and power coefficients fitted on 15 published tests as lines in pitch/diameter. Median error 4% (thrust) and 6% (power) on those tests, worst 17% and 30% |
| Flight time | 80% of pack energy at nominal voltage / (hover power + avionics). Mixed flying is 70-85% of hover time |
| Battery mass, prop mass, ESC mass | Estimates when not given (160 Wh/kg LiPo, 220 Wh/kg Li-ion; 0.11 x D^2 g per prop; 0.6 g per amp per ESC) |
| ESC size | Next standard size above 1.25 x full-throttle current per motor |
| Prop fit | 90% of the gap between adjacent motors: wheelbase x sin(180 / motors) |

Not modelled: coaxial layouts, frame drag, forward-flight power, wind, voltage sag and
temperature limits. It is a planning tool, not a bench test.

## Data

`data-raw/motors.json` holds 16 motor and prop tests from T-Motor, Hobbywing, iFlight and
ReflexDrive (made in India), each with its source URL and the date it was copied
(27 Dec 2026). `tools/build_catalog.mjs` turns it into `site/js/catalog.js` and fits the
estimate model's coefficients:

```shell
node tools/build_catalog.mjs
```

The test data belongs to the makers named with each motor. Two tables (MN4014 and MN3110)
have only five rows, and the ReflexDrive spec sheets list a lower max thrust than their
own tables; the notes on each record say so.

## Layout

```text
data-raw/motors.json          sourced test tables
tools/build_catalog.mjs       builds site/js/catalog.js and the calibration
site/                         the website (deploy this folder)
  index.html, styles.css      the page
  js/engine.js                the sizing engine
  js/catalog.js               generated motor data
  js/planner-page.js          the page object the forms and the assistant share
  js/tool-schemas.js          tool schemas shared by page, bridge and MCP
  js/mcp-core.js              the MCP server logic
  api/mcp.js                  Vercel function for /api/mcp
  site-actions.js             the assistant's website_* actions
  site.js                     boots the browser runtime
  drone_build_planner.hocon   network source; .network.json is generated from it
  agent-manifest.json, links.json, agent-mcp.json, .well-known/   public agent files
  bridge/                     action bridge other agent sites load
  runtime/                    the agentic-web browser runtime, unchanged (Apache 2.0)
  tests/                      Node tests
  vercel.json, _headers       CORS and CSP headers for Vercel, Netlify or Cloudflare Pages
```

## Run and test locally

From a clone of [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web),
with Node.js 22 or newer:

```shell
# Rebuild the network file after editing the .hocon or the manifest
node skills/agentify-website/scripts/build_network.mjs <path>/site/drone_build_planner.hocon --manifest <path>/site/agent-manifest.json

# Serve the site with the CORS headers a host must send
node skills/agentify-website/scripts/serve_site.mjs <path>/site --port 8080

# Tests (engine, MCP and the actions through the real runtime, no AI calls)
cd <path>/site && node --test "tests/*.test.mjs"
```

Open http://127.0.0.1:8080/, expand **AI model settings** in the assistant and add a key.
On 127.0.0.1 the runtime also keeps the key in a cookie other local pages can read, so
use a key with a low spending limit, then delete the saved setup and close the tab.

## Privacy

The assistant sends the visitor's messages, and the results it reads, to the AI provider
the visitor chooses, with the visitor's own key. The key stays in the visitor's browser.
DroneSizer has no server that sees the chat. The MCP endpoint receives only the
arguments of each tool call and keeps nothing.
