# Devpost submission draft

## Project name (39 of 60 characters)

DroneSizer: Agentic Drone Build Planner

## Elevator pitch (177 of 200 characters)

Size drone motors, props, ESCs and batteries from makers' real thrust test data. Any AI agent can call it: chat on the page, link from another agent site, or use its MCP server.

## Description

### Inspiration

Our team builds search-and-rescue drones for the NIDAR competition. Choosing motors,
props and batteries took us days of reading spec sheets, and the numbers we found online
often disagreed with the makers' own test tables. The best-known calculator keeps its full
parts database behind a paid membership and its data can't be reused. AI assistants make
it worse: ask one which motor lifts a 7 kg quad and it invents thrust figures.

### What it does

DroneSizer checks a multirotor build and finds builds that work:

- **Check a build:** all-up weight, max thrust, thrust-to-weight, hover throttle, power and
  current, hover and mixed-flying time, ESC size, battery C rating, prop fit on the frame,
  and air density at altitude, with warnings in plain words.
- **Find a build:** give the frame and payload. It tries every tested motor with battery
  sizes from 450 to 57,000 mAh and ranks the builds that meet your thrust-to-weight target
  by hover time.
- **Measured, not guessed:** for the 16 tested motor and prop combinations (T-Motor,
  Hobbywing, iFlight, and ReflexDrive, made in India), every number is interpolated from
  the maker's published test rows, with the source linked. Any other motor gets an
  estimate from coefficients fitted on those same tests, and it is labelled as one.

### How it is agentic

- **Assistant on the page:** a two-agent network runs in the visitor's browser on their own
  key. The front agent talks to the visitor and the propulsion_sizer specialist calls the
  sizing tools. Its instructions forbid any number that didn't come from a tool result.
- **Callable by other agent sites:** its network URL is public, and its action bridge
  shares four read-only tools (list motors, check a build, suggest builds, method notes)
  with every site.
- **MCP server:** the same engine as a stateless, read-only MCP endpoint, so Claude,
  Cursor or any MCP client can size a drone too.
- **One engine everywhere:** the page's forms, the agents, the bridge and the MCP server
  all call the same JavaScript module, so every caller gets the same answer.

### How we built it

Plain HTML, CSS and JavaScript modules, the challenge's browser runtime, a HOCON network
built with the agentify-website skill, and one Vercel function for MCP. We copied 16
manufacturer test tables into a JSON file with source URLs, then fitted thrust and power
coefficients on them. The estimate for a ReflexDrive RD5008 from KV and prop size alone
lands within about 7% of its measured hover power. 16 Node tests check the engine against
the makers' rows, the MCP server, and the actions through the real runtime with a scripted
model.

### Challenges

Makers' data is messy: one spec sheet lists 3 kgf max thrust while its own table shows
4.2 kg, some tables have five rows and some have no voltage column. We kept every
inconsistency in the data notes instead of hiding it.

### What's next

More tested motors (especially Indian makers), coaxial and fixed-wing VTOL support,
measured battery packs, and community-submitted bench tests with their raw files.

### Built with

javascript, html, css, json, hocon, mcp, vercel, open-agentic-web-runtime

## Demo video script (about 2 minutes 30 seconds)

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00-0:15 | Your NIDAR drone frame, then the DroneSizer page | "Picking motors and batteries for a drone means hours of spec sheets, and AI chatbots make up thrust numbers. DroneSizer uses the makers' real test data, and any AI agent can use it." |
| 0:15-0:45 | Check a build: ReflexDrive RD5008 + 18x6.1, 4 motors, 6S 22000 mAh 25C, 2500 g frame, 1000 g payload, 750 mm | "Here's our rescue drone. About 28 minutes of hover, but 1.8 to 1 thrust-to-weight, so DroneSizer warns us. Every number is marked measured, with a link to the maker's test table." |
| 0:45-1:05 | Find a build with the same frame and payload | "Now let it search. It tries every tested motor with every battery size and ranks what reaches 2 to 1. One click puts a build back into the checker." |
| 1:05-1:45 | Assistant: "My 750 mm quad weighs 2.5 kg with electronics and carries 1 kg. Which motors and battery fly longest?" then "Show it on the page" | "The assistant runs in my browser on my own key. It hands the sizing to a specialist agent, which calls the same tools, and it quotes only tool results. When I ask, it fills the page." |
| 1:45-2:00 | Ask "Can you order these motors?" | "It's honest about what it can't do." |
| 2:00-2:20 | An MCP client (Claude or MCP Inspector) calling check_build on /api/mcp | "Outside the browser, the same engine is an MCP server, so any agent can size a drone." |
| 2:20-2:30 | Tested motors table and method section | "Open data, sources on every row, and Made in India motors included. DroneSizer." |
