/**
 * Help command and documentation for Tennis Group Bot.
 * Provides general command overview as well as detailed usage, options, and examples
 * for specific commands when requested (e.g. `!help courts`, `!help poll`, `!help score`).
 */

const COMMAND_HELP = {
  bookings: {
    title: '📅 Court Bookings & Schedule (!courtbookings)',
    description: 'Retrieves active court bookings, reserved courts, match types, and player names at Silver Creek Valley Country Club (SCVCC).',
    usage: '!courtbookings [when] [time] [court] [pb] [player] [--group="<groupName>"]',
    options: [
      '`[when]` — Date or day of the week to inspect bookings for (e.g. "today", "tomorrow", "saturday", "10/25"; defaults to today)',
      '`[time]` — Filter bookings by start time or period of day (e.g. "6pm", "9:30am", "morning", "afternoon", "evening")',
      '`[court]` — Filter bookings to a specific court (e.g. "Court 2", "Court 4")',
      '`[pb]` — Check pickleball court bookings instead of tennis courts',
      '`[player]` — Filter bookings by member or player name (e.g. "for Pramod")',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!courtbookings', '!bookings', '!booking', '!courtreservations', '!courtreservation', '!reservations', '!reservation', '!courtschedule'],
    examples: [
      "!courtbookings — View today's court bookings",
      "!courtbookings tomorrow — Full booked court schedule for tomorrow",
      "!courtbookings tomorrow 6pm — Check booked courts tomorrow at 6:00 PM",
      "!courtbookings saturday morning — Bookings for Saturday morning",
      "!courtbookings Court 2 tomorrow — Bookings specifically on Court 2 tomorrow",
      "!courtbookings pb tomorrow — Pickleball court bookings tomorrow",
      "!courtbookings tomorrow for Pramod — Check when Pramod is booked to play tomorrow"
    ]
  },
  bookcourt: {
    title: '🎾 Book Court (!bookcourt / !reservecourt)',
    description: 'Books a tennis or pickleball court at Silver Creek Valley Country Club (SCVCC) directly for a given date/time, OR books additional courts for an existing match poll (meeting current votes, full poll size with "all", or an explicit count).',
    usage: '!bookcourt [Court <N>] <time> [when] [singles/doubles] [duration] [pb] [for <requester>] [with <players>] [--group="<groupName>"] | !bookcourt <pollId> [all|<count>] [Court <N>] [--booking-duration=<30|60|90|120>] [--group="<groupName>"]',
    options: [
      '`<time>` — Booking start time (e.g. "9am", "6:30pm", "18:00")',
      '`[Court <N>]` — Specific court to book (e.g. "Court 2", "Court 4"; defaults to first available court)',
      '`[when]` — Reservation date or day (e.g. "today", "tomorrow", "10/25/2026"; defaults to today)',
      '`[singles/doubles]` — Match format: "singles" (2 players) or "doubles" (4 players; default)',
      '`[duration]` — Length of booking (e.g. "60min", "90min", "120min"; defaults to 90 minutes)',
      '`[pb]` — Book a pickleball court instead of a tennis court',
      '`[for <requester>]` — Club member account whose credentials are used to make the booking',
      '`[with <players>]` — Comma-separated list of teammates to include on the reservation',
      '`<pollId> [all|<count>] [Court <N>] [duration]` — Poll or session ID: with no count, books courts needed for current votes; with "all", books courts up to full poll size; with `<count>`, books that many additional courts; optionally target a specific court (e.g. `Court 3` or `c3`) or override duration (e.g. `60min`, `1h`, `--booking-duration=60m`)',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID for booking'
    ],
    aliases: ['!bookcourt', '!reservecourt', '!book', '!reserve'],
    examples: [
      '!bookcourt Court 2 9am tomorrow — Book Court 2 tomorrow at 9:00 AM',
      '!bookcourt 6pm tomorrow with Alice, Bob — Book doubles court at 6:00 PM with teammates',
      '!bookcourt Court 1 10:30am today doubles 90min for Roger with Rafa, Novak — Book specific court, duration, and players',
      '!bookcourt pb 6pm tomorrow — Book a pickleball court tomorrow at 6:00 PM',
      '!bookcourt poll_123 — Book additional courts needed for current votes on poll_123',
      '!bookcourt poll_123 all — Book remaining courts up to full poll size for poll_123',
      '!bookcourt poll_123 2 — Book 2 additional courts for poll_123',
      '!bookcourt poll_123 Court 3 — Book specifically Court 3 for poll_123',
      '!bookcourt poll_123 60min — Book additional 60-minute courts for poll_123'
    ]
  },
  modifycourt: {
    title: "📝 Modify Court Booking (!modifycourt / !updatecourt)",
    description: "Modifies an existing SCVCC court reservation (court, date, time, duration, party size, or players) by reservation ID or by referencing existing court & date, and synchronizes matching poll state. Group admins can pass a group name or JID to modify bookings for a specific group.",
    usage: "!modifycourt <reservationId> [to Court <N>] [time] [when] [singles/doubles] [duration] [with <players>] [--group=\"<groupName>\"] | !modifycourt <oldCourt> <oldWhen> [oldTime] to [Court <N>] [time] [when] [players] [--group=\"<groupName>\"]",
    options: [
      "`<reservationId>` — Reservation confirmation number to modify (or specify existing court and date to auto-detect)",
      "`to [Court <N>]` — New court to change reservation to (e.g. \"Court 2\", \"Court 4\")",
      "`[time]` — New start time (e.g. \"7pm\", \"6:30pm\", \"10am\")",
      "`[when]` — New reservation date or day (e.g. \"tomorrow\", \"Friday\", \"11/04/2026\")",
      "`[singles/doubles]` — Match format: \"singles\" (2 players) or \"doubles\" (4 players)",
      "`[duration]` — Length of booking (e.g. \"60min\", \"90min\", \"120min\")",
      "`[with <players>]` — Updated comma-separated list of teammates on the reservation",
      "`--group=\"<groupName>\"` — (Admin only) Target WhatsApp group name or JID to modify the court booking for"
    ],
    aliases: ["!modifycourt", "!modifycourtbooking", "!modifybooking", "!modifyreservation", "!updatecourt", "!updatecourtbooking", "!updatebooking", "!updatereservation"],
    examples: [
      "!modifycourt 194193 to Court 1 7pm — Update reservation #194193 to Court 1 at 7:00 PM",
      "!modifycourt 194193 to Court 2 — Move reservation #194193 to Court 2",
      "!modifycourt 194193 7:30pm — Change reservation #194193 time to 7:30 PM",
      "!modifycourt Court 2 tomorrow 6:30pm to Court 1 7pm — Auto-find reservation for Court 2 tomorrow and move to Court 1 at 7:00 PM",
      "!modifycourt 194193 with Roger, Rafa, Novak — Update players on reservation #194193",
      "!modifycourt Court 3 tomorrow 6:30pm to 7pm — Modify just the time to 7:00 PM preserving Court 3",
      "!modifycourt Court 3 Thursday to 7pm — Move Court 3 on Thursday to 7:00 PM preserving court number",
      "!modifycourt Thursday to 7pm — Move all court bookings for Thursday to 7:00 PM preserving respective court numbers",
      "!modifycourt 194193 to Court 1 7pm --group=\"Bot-testing\" — (Admin) Update reservation for a specific group"
    ]
  },
  cancelcourt: {
    title: '🗑️ Cancel Court Reservation (!cancelcourt)',
    description: 'Cancels an existing SCVCC court reservation by its confirmation or reservation ID number.',
    usage: '!cancelcourt <reservationId> [--group="<groupName>"] | !cancelreservation <reservationId> [--group="<groupName>"]',
    options: [
      '`<reservationId>` — Confirmation or reservation number of the SCVCC booking to cancel',
      '`[--group="<groupName>"]` — (DM admin only) Target WhatsApp group name or JID'
    ],
    aliases: ['!cancelcourt', '!cancelreservation'],
    examples: [
      '!cancelcourt 194193 — Cancel reservation #194193',
      '!cancelreservation 194192 — Cancel reservation #194192'
    ]
  },
  mybookings: {
    title: '📋 My Court Bookings (!mybookings)',
    description: 'Retrieves upcoming court reservations and details for club member accounts.',
    usage: '!mybookings [--group="<groupName>"]',
    options: [
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID (defaults to configured club accounts)'
    ],
    aliases: ['!mybookings', '!myreservations', '!mycourts'],
    examples: [
      '!mybookings — View your upcoming club court reservations'
    ]
  },
  pausecourtbookings: {
    title: '⏸️ Pause & Resume Court Bookings (!pausecourtbookings / !resumecourtbookings)',
    description: 'Pauses or resumes court bookings for a group (group admins or superadmin) or across all groups (superadmin only). When paused, automatic court pre-bookings and direct court bookings are suspended while preserving existing venue configurations.',
    usage: '!pausecourtbookings [group|all] | !resumecourtbookings [group|all]\n  (aliases: !pauseallcourtbookings, !resumeallcourtbookings, !pausecourts, !resumecourts)',
    options: [
      '`[group]` — Specific group name or WhatsApp JID to pause or resume court bookings for (defaults to current group; group admins or superadmin)',
      '`all` — (Superadmin only) Pause or resume automated and direct court bookings across all groups'
    ],
    aliases: ['!pausecourtbookings', '!resumecourtbookings', '!pausecourtbooking', '!resumecourtbooking', '!pausecourts', '!resumecourts', '!pausecourt', '!resumecourt', '!pauseallcourtbookings', '!resumeallcourtbookings'],
    examples: [
      '!pausecourtbookings — (Admin) Pause court bookings for the current group',
      '!resumecourtbookings — (Admin) Resume court bookings for the current group',
      '!pausecourtbookings Bot-testing — (Admin/Superadmin) Pause court bookings for a specific group',
      '!resumecourtbookings Bot-testing — (Admin/Superadmin) Resume court bookings for a specific group',
      '!pausecourtbookings all — (Superadmin only) Pause court bookings across all groups',
      '!resumecourtbookings all — (Superadmin only) Resume court bookings across all groups',
      '!pauseallcourtbookings — (Superadmin only) Pause court bookings across all groups with a single command',
      '!resumeallcourtbookings — (Superadmin only) Resume court bookings across all groups with a single command'
    ]
  },
  webcam: {
    title: '📹 Court Webcam (!webcam / !camera / !courtcam)',
    description: 'Sends a real-time photo snapshot of the tennis courts at Silver Creek Valley Country Club (SCVCC), with an option to capture a 10-second video clip.',
    usage: '!webcam [video] [--group="<groupName>"] | !camera [video] [--group="<groupName>"] | !courtcam [video] | !cam',
    options: [
      '`video` — Capture and send a 10-second live court video clip instead of a static photo snapshot',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID',
      'No options — Send a real-time photo snapshot of the SCVCC tennis courts (default)'
    ],
    aliases: ['!webcam', '!camera', '!courtcam', '!cam', '!courtwebcam', '!courtswebcam'],
    examples: [
      '!webcam — Send a live court photo snapshot (default)',
      '!webcam video — Send a live 10-second court video clip',
      '!camera — Check court conditions via live camera'
    ]
  },
  courts: {
    title: '🎾 Court Availability (!courts)',
    description: 'Checks real-time tennis (Courts 1–6) and pickleball court availability and open slot durations at Silver Creek Valley Country Club (SCVCC).',
    usage: '!courts [when] [time] [court] [pb] [--group="<groupName>"]',
    options: [
      '`[when]` — Date or day of the week to check availability for (e.g. "today", "tomorrow", "saturday", "10/25"; defaults to today)',
      '`[time]` — Filter availability by start time or period (e.g. "6pm", "9:30am", "morning", "evening")',
      '`[court]` — Filter availability to a specific court (e.g. "Court 2")',
      '`[pb]` — Check pickleball court availability instead of tennis courts',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!courts', '!court', '!courtstatus', '!courtavailability', '!courtavail'],
    examples: [
      "!courts — View today's available court times",
      "!courts tomorrow — Full schedule for tomorrow",
      "!courts 6pm — Check 6:00 PM availability today",
      "!courts tomorrow 5pm — Check 5:00 PM availability tomorrow",
      "!courts saturday morning Court 2 — Check Court 2 on Saturday morning",
      "!courts pb tomorrow — Check Pickleball courts tomorrow",
      "!courts evening — Filter evening slots (5:00 PM onwards)"
    ]
  },
  poll: {
    title: '📋 Create Match Poll (!poll)',
    description: 'Creates a match scheduling WhatsApp poll for fixed spots (2, 4, 8, 12, 16), auto-calculated spots based on SCVCC pre-booked & free courts, Yes/No opt-in (unlimited or capped with `opt-in [size]`), or multi-time slots (same-day or multi-day with optional per-slot limits). Supports specifying a future poll creation time using the at option (e.g. at 8am, at 1 day before at 6pm, at Friday 6pm). Court handling is controlled by --courts-strategy=book|lookup|none (default: none). Supports automated court pre-booking with custom player rosters, advance strategies, and look-around search windows.',
    usage: '!poll [size/auto/opt-in [size]] [when / time1, time2, ...] [at <postTime>] [--title="<title>"] [--courts-strategy=book|lookup|none] [--booking-duration=<30|60|90|120>] [--booking-court-preference="<order>"] [--max-courts=<N>] [--min-keep-courts=<N|0|off|default>] [--single-vote|--multi-vote] [--single-session|--independent-sessions] [--lineups=filled|fallback|manual|none] [--lineup-lead-time=<duration>] [--slot-check|--no-slot-check] [--pre-allocate-slots] [--reminders|--no-reminders] [--pin|--no-pin] [--pin-duration=<24h|7d|30d>] [--unpin-at-closing-time] [--pre-book-courts=<N>] [--booking-players="..."] [--booking-strategy=advanced|standard] [--booking-schedule="..."] [--look-around="<window>"] (or @tenbot create a poll [for <N>/auto] [when])',
    options: [
      '`size`, `auto`, or `opt-in [size]` — Number of player spots (2 for singles, 4/8/12/16 for doubles), "auto" to calculate spots based on SCVCC court availability, or `opt-in [N]` for a Yes/No poll (optionally capped at N players, 1–40; stays a single Yes/No poll even for >12). When court booking/lookup is enabled (--courts-strategy=book|lookup), a numerical size acts as the maximum cap and scales down if fewer booked, available, or tentative courts are found. Leave empty for an unlimited Yes/No opt-in poll (or unlimited per-slot capacity in multi-time polls)',
      '`when` — Match day and/or start time(s). Specify multiple times separated by commas for a multi-time poll (up to 12 time slots; at 12 slots, "No / Can\'t play" is omitted to fit WhatsApp\'s 12-option limit — e.g. "Saturday 8am, 9:30am, 4pm", "Saturday 8:30am+, 7pm+" where `+` means that time or later, "Sat 8am, Sun 9am", or with per-slot limits "Saturday 8:30am+(4), 9:30am(8)", "8am:4, 9:30am(unlimited)")',
      '`[at <postTime>]` — When to create and post the poll to the group (poll creation time; e.g. "at 8am", "at 1 day before at 6pm", "at 2h before", "at Friday 6pm"; if in the future, the poll is scheduled and automatically posted at that time; defaults to immediate poll creation)',
      '`--title="<title>"` — Optional custom title for the poll (or `--no-title` / `--title=none` to clear)',
      '`--courts-strategy=book|lookup|none` — Court handling strategy: "book" (pre-books courts before play time and checks court availability), "lookup" (checks court availability during poll creation without pre-booking), or "none" (no court handling; default)',
      '`--booking-court-preference="<order>"` (or `--court-preference="<order>"`) — Preferred court numbers in priority order for availability checks and bookings (e.g. "2, 3, 1", "Court 2, Court 3")',
      '`--max-courts=<N>` — Maximum courts to use for auto-sized polls (includes pre-booked, tentative, and available; 4 slots/court)',
      '`--min-keep-courts=<N|0|off|default>` (or `--min-courts-to-keep`, `--no-min-keep-courts`) — Minimum number of booked courts to keep from automatic low-vote court cancellation (`0–20`; `0`/`off` overrides a group floor, `default` uses group default)',
      '`--single-vote` / `--multi-vote` — For multi-time polls: allow voters to select only one time slot (`--single-vote`) or multiple time slots (`--multi-vote`, default)',
      '`--single-session` / `--independent-sessions` (or `--multi-session-mode=single_session|independent`) — For multi-time polls: generate each slot\'s lineup independently (`--independent-sessions`, default) or prevent a player from being placed into lineups across multiple time slots (`--single-session`)',
      '`--lineups=filled|fallback|manual|none` — Lineup generation mode: "filled" (auto-generate when full; default), "fallback" (auto-generate at lead time if no manual lineup posted; posts manual lineup infographic at lead time if posted), "manual" (read manual lineups from chat and post infographic at lead time), or "none" (disabled — no bot lineup parsing or generation)',
      '`--lineup-lead-time=<duration>` — Lead time before play time for fallback/manual lineup infographic and reminders (e.g. "30m", "1h"; default: 30m)',
      '`--slot-check` / `--no-slot-check` — Enable or disable slot conflict checking (warns voters who pick an already-claimed slot or exceed a multi-time slot limit)',
      '`--pre-allocate-slots` — Include pre-allocated court slots as named voting options (or pre-seed booked players into multi-time slots)',
      '`--reminders` / `--no-reminders` — Enable or disable automated match reminder notifications (default: on for single-time polls, off for multi-time polls)',
      '`--pin` / `--no-pin` — Pin the created poll message in the WhatsApp chat; automatically unpins when play is completed (using court booking duration from play start time, or group playDuration if court booking is disabled; pin default: off)',
      '`--pin-duration=<24h|7d|30d>` — How long to keep the poll pinned in WhatsApp (default: auto — 7d, or 30d if match is >7 days out)',
      '`--unpin-at-closing-time` / `--no-unpin-at-closing-time` — Keep the poll pinned until court closing time (default: 10:00 PM PT; implies `--pin`) instead of unpinning after play completes',

      '`--pre-book-courts=<N>` — Number of courts to pre-book (e.g. 1 or 2; defaults to `--max-courts` if specified, otherwise group setting)',
      '`--booking-players="..."` — Comma-separated list of club member names to use for court reservations',
      '`--booking-strategy=advanced|standard` — Court booking strategy: "advanced" (pre-book on custom schedule) or "standard" (instant pre-book when poll is created)',
      '`--booking-schedule="<offset>"` — Advance booking trigger schedule (e.g. "-7days 7:00AM")',
      '`--booking-duration=<30|60|90|120>` (or shorthand like `60min`, `1h`, `1.5h`, `2h`) — Court booking & availability check duration in minutes (valid: 30, 60, 90 [default], 120; overrides group default)',
      '`--look-around="<window>"` — Time window to search for available/prebooked courts around requested time (e.g. "30m", "1 hour")'
    ],
    aliases: ['!poll', '!createpoll', '!makepoll', '!newpoll', '!optinpoll', '!yesnopoll', '!createoptinpoll', '!createyesnopoll', '!multitimepoll', '!multipoll'],
    examples: [
      '!poll 4 tomorrow 7pm at 8am — Schedule a 4-player poll for tomorrow 7:00 PM to be created tomorrow at 8:00 AM',
      '!poll auto Saturday 9am at Friday 6pm — Schedule auto poll for Saturday to be created on Friday at 6:00 PM',
      '!poll auto tomorrow 6:30pm --courts-strategy=lookup --look-around=1h — Auto poll searching 6:30pm, 7pm, and 7:30pm for available/prebooked courts',
      '!poll auto tomorrow 9am — Auto-calculates spots (4, 8, or 12) from SCVCC pre-booked & 90m free courts',
      '!poll auto tomorrow 7pm --max-courts=3 — Auto poll capped at 3 courts (maximum 12 voting slots)',
      '!poll auto tomorrow 7pm --courts-strategy=lookup --booking-court-preference="2, 3, 1" — Auto poll prioritizing Court 2, then Court 3, then Court 1',
      '!poll auto tomorrow 7pm --courts-strategy=book --booking-court-preference="2, 3, 1" — Auto poll pre-booking with court preference',
      '!poll 4 tomorrow 9am — 4-player doubles poll for tomorrow at 9:00 AM (default: does not check court availability)',
      '!poll 4 tomorrow 9am --courts-strategy=lookup — 4-player doubles poll considering SCVCC court availability',
      '!poll Saturday 8am, 9:30am, 4pm — Multi-time poll with 3 time slots and a "No, can\'t play" option',
      '!poll Saturday 8:30am+(4), 7pm+(4) — Multi-time poll with "+" indicating 8:30 AM or later and 7 PM or later',
      '!poll 4 Saturday 8am, 9:30am, 4pm — Multi-time poll with 4 spots per time slot',
      '!poll Saturday 8am(4), 9:30am(8), 4pm(unlimited) — Multi-time poll with custom per-slot player limits',
      '!poll Sat 8am, Sun 9am --single-vote — Multi-day multi-time poll where voters can pick only one time slot',
      '!poll 4 Saturday 8am, 9:30am --independent-sessions — Multi-time poll allowing players in multiple session lineups',
      '!poll 4 tomorrow 6:30pm with look around of 30 mins — 4-player poll looking for courts at 6:30pm and 7pm',
      '!poll 4 tomorrow 9am --courts-strategy=book — Create poll and automatically pre-book 1 court at SCVCC',
      '!poll 4 tomorrow 9am 60min --courts-strategy=book — Create poll and pre-book a 60-minute court (or check 60m availability)',
      '!poll 8 tomorrow 9am --pre-book-courts=2 — Create 8-player poll and pre-book 2 courts',
      '!poll 8 tomorrow 7pm --courts-strategy=book --pre-book-courts=2 --min-keep-courts=1 — Book 2 courts and protect at least 1 court from low-vote auto-cancellation',
      '!poll 4 tomorrow 9am with players ["Pramod Immaneni, Kejal Patel"] — Pre-book court with specific players',
      '!poll 2 today 6pm — 2-player singles poll',
      '!poll tomorrow 7pm — Yes/No opt-in poll (no player count specified)',
      '!poll opt-in 8 tomorrow 7pm — Yes/No opt-in poll capped at 8 spots max',
      '!optinpoll 16 Friday 7pm — Single Yes/No opt-in poll capped at 16 spots max (waitlists excess Yes votes)',
      '!poll 4 7pm --lineups=manual — Fixed 4-spot poll with manual lineups read from chat',
      '!poll auto tomorrow 7pm --pre-allocate-slots — Auto poll with named slots for booking players on prebooked courts',
      '!poll 4 Friday 7pm --title="Friday Night Lights" — Create a 4-player poll with a custom title',
      '!poll 4 tomorrow 7pm --pin — Create a 4-player poll and pin it in the chat',
      '@tenbot create a poll for auto on Saturday 9am — Auto poll for Saturday'
    ]
  },
  simulatepoll: {
    title: '🎾 Simulate Match Poll (!simulatepoll / !simulaterecurring)',
    description: 'Generates a mock throwaway WhatsApp match poll that is not tracked, recorded, or saved anywhere, allowing you to preview how the poll and court availability will look for a given day, multi-time schedule, or future date. For recurring polls, you can check how many slots and courts would be in the poll on a future date.',
    usage: '!simulatepoll [size/auto/opt-in [size]] [when / time1, time2, ...] [--courts-strategy=book|lookup|none] [--booking-duration=<30|60|90|120>] [--max-courts=<N>] [--min-keep-courts=<N|0|off>] [--single-vote|--multi-vote] [--single-session|--independent-sessions] [--lineups=filled|fallback|manual|none] [--pre-allocate-slots] [--pin|--no-pin] [--pin-duration=<24h|7d|30d>] [--look-around=<window>] [--group="<groupName>"]\n  !simulaterecurring [scheduleId] [futureDate] [--group="<groupName>"] (or !simulatepoll <scheduleId> [futureDate] [--group="<groupName>"])',
    options: [
      '`[size/auto/opt-in [size]]` — Number of spots (2, 4, 8, 12, 16), "auto" to calculate spots based on court availability, or `opt-in [N]` for an uncapped or N-spot capped Yes/No poll',
      '`[when]` — Day and/or time(s) to simulate (e.g. "tomorrow 7pm", "friday 6pm", "Saturday 8am, 9:30am, 4pm")',
      '`[scheduleId]` — Target recurring schedule ID (e.g. rec_1) to simulate recurring poll for a future date',
      '`[futureDate]` — Future date or day of week to simulate recurring poll for (e.g. "Friday", "next Monday", "2026-11-06")',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID for group court/config settings and recurring schedules',
      '`--title="<title>"` — Optional custom title for the simulated poll',
      '`--courts-strategy=book|lookup|none` — Court handling strategy (default: lookup for simulation)',
      '`--booking-court-preference="<order>"` (or `--court-preference="<order>"`) — Preferred court numbers in priority order for simulated availability checks (e.g. "2, 3, 1")',
      '`--max-courts=<N>` — Maximum courts for auto-sized polls (4 slots/court)',
      '`--min-keep-courts=<N|0|off>` — Preview minimum booked courts protected from automatic low-vote court cancellation (`0–20`)',
      '`--single-vote` / `--multi-vote` — Preview single-vote or multi-vote mode for multi-time polls',
      '`--single-session` / `--independent-sessions` — Preview session lineup mode for multi-time polls',
      '`--lineups=filled|fallback|manual|none` — Lineup generation mode for the simulated poll',
      '`--pre-allocate-slots` — Include pre-allocated court slots as named options in the simulated poll',
      '`--booking-duration=<30|60|90|120>` (or `60min`, `1h`) — Preview court availability for a custom court duration (30, 60, 90 [default], or 120 mins)',
      '`--look-around=<window>` — Time window to search for courts (e.g. "30m", "1h")',
      '`--pin` / `--no-pin` — Preview whether the poll would be pinned in WhatsApp (no actual pin is sent during simulation)',
      '`--pin-duration=<24h|7d|30d>` — Preview pin duration in simulation output',
      '`--unpin-at-closing-time` — Preview unpinning at court closing time instead of after play completes'
    ],
    aliases: ['!simulatepoll', '!simpoll', '!mockpoll', '!testpoll', '!dryrunpoll', '!simulaterecurring', '!simulaterecurringpoll', '!simrecurring', '!simrecurringpoll'],
    examples: [
      '!simulatepoll auto tomorrow 7pm — Simulate auto poll for tomorrow evening with SCVCC courts',
      '!simulatepoll 8 friday 6:30pm --look-around=1h — Simulate 8-player poll with 1-hour court search window',
      '!simulatepoll opt-in 8 tomorrow 7pm — Simulate a Yes/No opt-in poll capped at 8 spots',
      '!simulatepoll Saturday 8am(4), 9:30am(8) --single-vote — Simulate a multi-time poll with per-slot limits',
      '!simulaterecurring rec_1 Friday — Simulate recurring poll rec_1 for upcoming Friday to check court slots',
      '!simulaterecurring rec_1 2026-11-06 — Check how many slots schedule rec_1 would have on Nov 6, 2026',
      '!simulaterecurring — Simulate next scheduled instance of your recurring poll'
    ]
  },
  matchups: {
    title: '⚖️ Matchups & Rotations (!matchups)',
    description: 'Generates balanced singles/doubles pairings and rotations from current active or filled match poll votes using player ratings, and assigns monthly-fair Ball Duty (1 player per court). Posts a visual Matchups & Ball Duty infographic card by default, or plain text with --text.',
    usage: '!matchups [pollName/time] [--text] (or !draw, !rematch)',
    options: [
      '`[pollName/time]` — Target a specific active or filled poll by title, match time, poll ID, or specific time slot in a multi-time poll (defaults to most recent active or filled poll)',
      '`--text` (`-t`) — Send plain text matchups instead of the visual infographic card',
      '`keeping <A> and <B> on same team` — Force specified players to be partnered together on the same team'
    ],
    aliases: ['!matchups', '!matchup', '!draw', '!rematch'],
    examples: [
      '!matchups — Generate matchups from the most recent active or filled poll',
      '!matchups 9am — Generate matchups specifically for the 9:00 AM poll or 9:00 AM slot in a multi-time poll',
      '!matchups --text — Generate matchups in plain text format',
      '!draw — Alias for !matchups',
      '!rematch — Re-shuffle and generate new rotations from existing players'
    ]
  },
  setlineup: {
    title: '📋 Set Poll Lineup (!setlineup)',
    description: 'Sets or appends a manual match lineup for a poll, saves it to the poll (preventing automatic fallback overwrites), and updates pair history and player activity.',
    usage: '!setlineup [pollTarget] [--append] [--announce [--text]] [--group="<groupName>"] <lineup>',
    options: [
      '`[pollTarget]` — Optional poll ID, schedule ID (`rec_1`), time (`7pm`, `9:30am`), or title (or pass `--poll="<target>"`)',
      '`--append` (`-a`, or `!appendlineup`) — Merge/append new courts or sets onto the poll\'s existing lineup instead of replacing it',
      '`--announce` (`--post`) — Also post the Matchups & Ball Duty card to the target group (combine with `--text` for plain text)',
      '`[--group="<groupName>"]` — (DM only, admins) Target WhatsApp group name, alias, or JID'
    ],
    aliases: ['!setlineup', '!addlineup', '!appendlineup', '!updatelineup'],
    examples: [
      '!setlineup Court 1: Alice & Bob vs Charlie & Dave',
      '!setlineup 7pm Court 1: Alice & Bob vs Charlie & Dave',
      '!setlineup --append 7pm Court 2: Eve & Frank vs Grace & Henry',
      '!appendlineup 7pm Court 2: Eve & Frank vs Grace & Henry',
      '!setlineup --group=EMT 7pm Court 1: Alice & Bob vs Charlie & Dave'
    ]
  },
  publishlineup: {
    title: '🖼️ Publish Lineup Infographic (!publishlineup)',
    description: 'Publishes or re-publishes the Matchups & Ball Duty infographic on demand for a poll\'s saved/manual lineup (or by replying to a manual lineup message).',
    usage: '!publishlineup [pollTarget] [--text] [--group="<groupName>"]',
    options: [
      '`[pollTarget]` — Optional poll ID, schedule ID (`rec_1`), time (`7pm`, `9:30am`), or title (or pass `--poll="<target>"`; defaults to the upcoming/latest poll with a saved lineup, or the quoted message)',
      '`--text` (`-t`) — Send plain text matchups instead of the visual infographic card',
      '`[--group="<groupName>"]` — (DM only, admins) Target WhatsApp group name, alias, or JID'
    ],
    aliases: ['!publishlineup', '!postlineup', '!publishlineups', '!postlineups'],
    examples: [
      '!publishlineup — Publish the saved/manual lineup infographic for the active/upcoming poll',
      '!publishlineup 7pm — Publish the saved lineup infographic for the 7pm poll or slot',
      '!publishlineup rec_1 --text — Publish the saved lineup in plain text',
      '!postlineup — Alias for !publishlineup',
      '!publishlineup --group=EMT 7pm — (DM admin) Publish the 7pm lineup infographic in EMT'
    ]
  },
  ballduty: {
    title: '🟡 Ball Duty Tracker (!ballduty)',
    description: 'Shows who has Ball Duty (bringing new tennis balls, 1 player per court) for the latest matchup draw and lists the trailing 30-day fairness standings stored in pair history. Allows swapping Ball Duty between players on the latest draw.',
    usage: '!ballduty [--group="<groupName>"] | !ballduty swap <player> [court] [--group="<groupName>"]',
    options: [
      'No options — View latest court Ball Duty assignments and trailing 30-day cans/sessions tally',
      '`swap <player> [court]` — Reassign Ball Duty on the latest draw to `<player>` (specify `[court]` if the draw has multiple courts)',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!ballduty', '!ballduties'],
    examples: [
      '!ballduty — View latest court Ball Duty & 30-day fairness standings',
      '!ballduty swap Mike — Assign Ball Duty on the latest single-court draw to Mike',
      '!ballduty swap Mike Court 2 — Assign Court 2 Ball Duty on the latest draw to Mike'
    ]
  },
  free: {
    title: '🙋 Player Availability (!free)',
    description: 'Tracks who is available to play tennis and when.',
    usage: '!free [when] | !notfree | !clearfree',
    options: [
      '`[when]` — Day and/or time you are free to play (e.g. "Sat 9am", "tomorrow evening", "today 6pm")',
      'No options — View the current list of who is marked available and when',
      '`!notfree` — Remove yourself from the availability list',
      '`!clearfree` — (Admin only) Clear the entire player availability list'
    ],
    aliases: ['!free', '!notfree', '!clearfree', '!avail', '!availability'],
    examples: [
      '!free Sat 9am — Mark yourself available for Saturday at 9:00 AM',
      '!free tomorrow evening — Mark yourself free tomorrow evening',
      '!free — View the list of who is currently free and when',
      '!notfree — Remove yourself from the availability list',
      '!clearfree — (Admin only) Clear the entire availability list'
    ]
  },
  score: {
    title: '🏆 Match Score Reporting (!score)',
    description: 'Records one or more match results, updates player ratings dynamically, and updates individual player leaderboard standings.',
    usage: '!score <side1> vs <side2> <score>  (separate multiple matches with newlines, ";", or ".")',
    options: [
      '`<side1>` — Name(s) of the first player or doubles pair (e.g. "Mike", "Mike & Sara", "Mike/Sara", or "Mike-Sara")',
      '`<side2>` — Name(s) of the second player or doubles pair (e.g. "John", "John & Alex", "John/Alex", or "John-Alex")',
      '`vs` — Records per-set W/L and points in the order entered (split sets allowed; unfinished sets count as a win for the leader if they won at least 4 games)',
      '`<score>` — Match scores by set, optionally comma-separated or in parentheses, including tiebreakers (e.g. "6-4 6-2", "6-4, 7-5", "(6-4 7-5)", "7-6(4)", "6-6 (10-7 tiebreaker)", "6-4 5-7 10-8")',
      'Multiple matches — Put each match on its own line or separate with `;` or `.` (prefixes like `Court 1:` or `1.` are stripped; each match gets its own ID)'
    ],
    aliases: ['!score'],
    examples: [
      '!score Mike vs John 6-4 6-2 — Singles match result',
      '!score Mike vs John 6-4 4-6 — 2-set singles match (split sets allowed)',
      '!score Mike & Sara vs John & Alex 6-4 7-5 — Doubles match result',
      '!score Mike/Sara vs John/Alex (6-4, 7-5) — Doubles with slash-separated partners (hyphen-separated like Mike-Sara & comma-separated or parenthesized scores also work)',
      '!score Mike vs John 6-4 4-6; Alice vs Bob 6-3 6-2 — Record multiple matches in one command (also works across multiple lines)',
      '@tenbot Mike & Sara beat John & Alex 6-4 — Free-form report in words',
      '@tenbot we won — Record win for your team after a drawn matchup (defaults to 6-3)',
      '!scores — View recent match scores (kept until the next monthly leaderboard reset)',
      '!editscore #1 6-3 6-4 — Edit an existing match score',
      '!deletescore #1 — Delete a match score and revert rating adjustments',
      '!leaderboard — View current monthly win/loss standings'
    ]
  },
  scores: {
    title: '🎾 Match Scores List (!scores)',
    description: 'Lists recorded match scores kept through the calendar month until the monthly leaderboard resets in the following month. Query recent scores, scores by day, or across a date range.',
    usage: '!scores [recent|today|yesterday|<day>|<date>|<start to end>]',
    options: [
      '`!scores` or `!scores [N]` — View recent match scores (default: 6)',
      '`!scores today` / `!scores yesterday` — View scores played today or yesterday',
      '`!scores <day>` — View scores for a specific day of the week (e.g. "!scores monday")',
      '`!scores <date>` — View scores for a specific date (e.g. "!scores 11/15" or "!scores 2026-11-15")',
      '`!scores <start> to <end>` — View scores across a date range (e.g. "!scores 11/10 to 11/15")',
      '`!scores last 7 days` / `!scores 7d` — View scores from the past 7 days',
      '`!editscore <#|ID> <score>` — Edit a recorded match score',
      '`!deletescore <#|ID>` — Delete a recorded match score and revert rating changes'
    ],
    aliases: ['!scores', '!results'],
    examples: [
      '!scores — View 6 most recent scores',
      '!scores 5 — View last 5 scores',
      '!scores today — View scores recorded today',
      '!scores monday — View scores from Monday',
      '!scores 11/10 to 11/15 — View scores between Nov 10 and Nov 15',
      '!editscore #1 6-4 7-5 — Update score for match #1',
      '!deletescore #1 — Remove match #1 and restore ratings'
    ]
  },
  leaderboard: {
    title: '🏅 Leaderboard & Club Honors (!leaderboard)',
    description: 'Generates a visual Leaderboard & Club Honors infographic card with Top 3 podium avatars, ranked standings (conservative smoothed average points per set, ranking players with the configured minimum sets played—5 by default—ahead of provisional players), and group superlatives (Streak Master, Giant Killer, Ice in Veins, The Baker, Dynamic Duo, Stock Rising, Court Ironman). Standings automatically reset at the start of each calendar month; match scores are preserved until the monthly leaderboard resets in the following month.',
    usage: '!leaderboard [--all] [--text] [--group="<groupName>"]',
    options: [
      'No options — Sends the Leaderboard & Club Honors infographic for the current calendar month',
      '`--all` (`-a`) — All-time standings & club honors across all retained scores across groups',
      '`--text` (`-t`) — Returns plain text standings and superlatives instead of an infographic image',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!leaderboard', '!standings'],
    examples: [
      '!leaderboard — View current month Leaderboard & Club Honors infographic',
      '!leaderboard --all — View all-time standings & honors across all retained scores',
      '!leaderboard --text — View plain text standings & superlatives'
    ]
  },
  h2h: {
    title: '🥊 Head-to-Head Rivalry (!h2h)',
    description: 'Generates a visual head-to-head rivalry infographic card with WhatsApp profile avatars, overall match/set/game record, tiebreak & close-set stats, bagels/breadsticks, as-partners record (1v1), and recent meetings.',
    usage: '!h2h <player> [--all] [--group="<groupName>"] | !h2h <player1> vs <player2> [--all] | !h2h <A>/<B> vs <C>/<D> [--all]',
    options: [
      '`<player>` — Pass a single player name (or `@mention`) to compare yourself against them',
      '`<player1> vs <player2>` — Head-to-head rivalry between two players across both singles and doubles matchups (`me` / `i` refers to you)',
      '`<A>/<B> vs <C>/<D>` — Doubles team vs team head-to-head (also supports `&` or comma separators)',
      '`--all` (`-a`) — Include all retained scores across all groups instead of just the current group',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!h2h', '!headtohead', '!rivalry'],
    examples: [
      '!h2h Bob — Compare your head-to-head record vs Bob',
      '!h2h Alice vs Bob — Compare Alice and Bob (includes singles, doubles & partner stats)',
      '!h2h Alice/Bob vs Carol/Dave — Doubles team head-to-head',
      '!h2h me vs Bob --all — All-time head-to-head across all groups'
    ]
  },
  stats: {
    title: '📈 Player Stats Card (!stats)',
    description: 'Generates a visual player stats infographic card with WhatsApp profile avatar, current streak, leaderboard rank, match/set/game record, recent form, tiebreaks, bagels/breadsticks, best doubles partner, toughest nemesis, earned badges, and recent matches.',
    usage: '!stats [player] [--all] [--group="<groupName>"]',
    options: [
      '`[player]` — Player name, alias, or `@mention` (defaults to your own card if omitted)',
      '`--all` (`-a`) — Aggregate all retained scores across all groups instead of just the current calendar month',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!stats', '!playerstats', '!mycard', '!card'],
    examples: [
      '!stats — View your own player stats card for the current month',
      '!stats Bob — View Bob\'s player stats card',
      '!stats --all — View your all-time stats across all retained scores',
      '!card Alice --all — View Alice\'s all-time player card'
    ]
  },
  dailytrend: {
    title: '📉 Daily Trend Card (!dailytrend)',
    description: 'Generates a current-month daily breakdown PNG infographic showing day-by-day NTRP rating progression for the current calendar month, a diverging daily sets won/lost bar chart with game differentials and weekend shading, plus active play days, best day, weekday vs weekend split, and month totals.',
    usage: '!dailytrend [player] [--all] [--group="<groupName>"]',
    options: [
      '`[player]` — Player name, alias, or `@mention` (defaults to your own chart if omitted)',
      '`--all` (`-a`) — Aggregate retained scores from the current calendar month across all groups instead of just the current group',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!dailytrend', '!dailystats', '!trend'],
    examples: [
      '!dailytrend — View your current-month daily rating & sets trend',
      '!dailytrend Bob — View Bob\'s current-month daily trend chart',
      '!trend Alice --all — View Alice\'s current-month daily trend across all groups'
    ]
  },
  monthlytrend: {
    title: '🗓️ Monthly Calendar Trend (!monthlytrend)',
    description: 'Generates a current-month calendar heatmap PNG infographic (Sun–Sat calendar grid for the current month) showing each day\'s sets W-L and game differential, a month-to-date rating curve sparkline, and a Sun–Sat day-of-week set win-rate breakdown.',
    usage: '!monthlytrend [player] [--all] [--group="<groupName>"]',
    options: [
      '`[player]` — Player name, alias, or `@mention` (defaults to your own calendar heatmap if omitted)',
      '`--all` (`-a`) — Aggregate retained scores from the current calendar month across all groups instead of just the current group',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!monthlytrend', '!monthlystats', '!monthly'],
    examples: [
      '!monthlytrend — View your current-month calendar play heatmap & day-of-week breakdown',
      '!monthlytrend Bob — View Bob\'s current-month calendar trend',
      '!monthly Alice --all — View Alice\'s current-month trend across all groups'
    ]
  },
  odds: {
    title: '🎲 Matchup Odds (!odds)',
    description: 'Calculates expected win probabilities between two players or doubles pairs using group Elo ratings (without revealing individual ratings), along with active win/loss streaks and head-to-head context. Pre-match odds badges also appear automatically in poll matchup announcements.',
    usage: '!odds <player> [--all] [--group="<groupName>"] | !odds <side1> vs <side2> [--all] [--group="<groupName>"]',
    options: [
      '`<player>` — Compare your win probability vs this player (`me` / `i` is implied)',
      '`<side1> vs <side2>` — Compare singles or doubles pairs (e.g. `Alice & Bob vs Carol & Dave` or `Alice/Bob vs Carol/Dave`)',
      '`--all` (`-a`) — Use all-time retained scores across groups for streak/H2H context',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!odds', '!matchupodds', '!winprob'],
    examples: [
      '!odds Bob — Check your matchup odds vs Bob',
      '!odds Alice vs Bob — Check win probabilities for Alice vs Bob',
      '!odds Alice/Bob vs Carol/Dave — Check doubles matchup odds with active form & H2H'
    ]
  },
  ratings: {
    title: '📊 Player Ratings (!ratings)',
    description: 'Manages skill ratings (2.5 to 4.5 scale) used to create balanced matchups.',
    usage: '!ratings [player | tier | active] [--text] | !setrating <rating> | !resetrating [player] | !unsetrating [player] [rating] | !ratingprovider [thetennisdesk|tennisrecord|none|default] [--group="<name>"] | !refreshratings [--all] [--group="<name>"]',
    options: [
      'No options — Send an adaptive visual NTRP infographic card (scales automatically for small, medium, and 25+ player groups)',
      '`!ratings <player>` (or `!ratings me`) — Send a player scout & rating trajectory card with balanced doubles window',
      '`!ratings <tier>` — Filter group ratings to a tier (`4.0+`, `3.5`, `3.0`, `<3.0`)',
      '`!ratings active` — Filter ratings to active group players',
      '`--text` (`-t`) — Return plain-text rating list instead of an infographic image',
      '`!setrating <rating>` — Update your own rating on the 2.5–4.5 skill scale',
      '`!setrating <player> = <rating>` — (Admin only) Update rating for another player',
      '`!resetrating [player]` — Reset your rating (or specified player) to baseline The Tennis Desk / TennisRecord rating',
      '`!unsetrating [player] [rating]` — Mark player as excluded from external rating lookups (pauses automatic updates; sets group default rating or optional rating)',
      '`!ratingprovider [thetennisdesk|tennisrecord|none|default] [--group="<name>"]` — View or (admin only) set the group rating provider (`thetennisdesk` default, `tennisrecord`, `none`, or `default` to reset)',
      '`!refreshratings [--all] [--group="<name>"]` — (Admin only) Force refresh player ratings from The Tennis Desk / TennisRecord (`--all` retries paused profiles; `--group` targets a specific group from DMs)',
      '`!trconfig` — View or update TennisRecord configuration (URL, certstatus, timeout, etc.)',
      '`!tdconfig` — View or update The Tennis Desk configuration (URL, timeout, minGapMs, etc.)',
      '`!certstatus` — Check TennisRecord SSL certificate validation status'
    ],
    aliases: ['!ratings', '!rating', '!setrating', '!myrating', '!resetrating', '!ratingreset', '!unsetrating', '!notennisrecord', '!unrated', '!norating', '!ratingprovider', '!setratingprovider', '!getratingprovider', '!refreshratings', '!tdconfig', '!tennisdesk', '!trconfig', '!tennisrecord', '!certstatus', '!certcheck', '!sslstatus', '!suspendcert', '!resumecert'],
    examples: [
      '!ratings — View adaptive visual NTRP roster card for the group',
      '!ratings Elena — View Elena\'s rating trajectory & balanced doubles partner window',
      '!ratings 3.5 — Filter ratings card to the 3.5–3.99 competitive tier',
      '!ratings --text — View all player ratings as plain text',
      '!setrating 4.0 (or @tenbot my rating is 4.0) — Update your own rating',
      "!setrating John = 3.75 — (Admin only) Update another player's rating",
      '!resetrating (or @tenbot reset my rating) — Reset your rating to baseline The Tennis Desk / TennisRecord rating',
      "!resetrating John — (Admin only) Reset another player's rating",
      "!unsetrating John — Pause external rating updates for John (uses group default rating, 3.0 by default)",
      "!unsetrating John = 3.5 — Pause external rating updates for John with initial rating 3.5",
      '!ratingprovider — View active dynamic rating provider and fallback behavior',
      '!ratingprovider tennisrecord — (Admin only) Switch primary rating provider to TennisRecord',
      '!refreshratings — (Admin only) Refresh player ratings from the group rating provider',
      '!refreshratings --all --group="Evening Tennis" — (Admin only) Refresh a specific group from DM, including paused profiles',
      '!tdconfig — View The Tennis Desk configuration (URL, timeout, pacing)',
      '!trconfig — View TennisRecord configuration (URL, certstatus, timeout)',
      '!trconfig set timeout=8000 — (Admin only) Update TennisRecord timeout to 8000ms'
    ]
  },
  alias: {
    title: '🏷️ Player Aliases (!alias / !setalias)',
    description: 'Manages player nicknames and aliases so the bot recognizes players under different names. WhatsApp group member tags are also automatically synced as group-scoped aliases.',
    usage: '!alias [player] | !aliases | !setalias [--global] <alias> | !setalias [--global] <name> = <alias> | !deletealias [--global] <alias>',
    options: [
      '`!alias` — List your own aliases',
      '`!alias <player>` — List aliases for a specific player (by name or alias)',
      '`!aliases` — List all registered players and their active aliases in the current group',
      '`!setalias <alias>` — Register a nickname or alias for yourself (scoped to the current group by default)',
      '`!setalias <player> = <alias>` — (Admin only) Register an alias for another player',
      '`!deletealias <alias>` — Remove an existing alias',
      '`--global` (`-G`) — Store or remove the alias globally across all groups instead of only the current group',
      '`--group="<name>"` — Target a specific group (useful from DMs)',
    ],
    aliases: ['!alias', '!aliases', '!setalias', '!addalias', '!deletealias', '!delalias', '!removealias', '!rmalias'],
    examples: [
      '!alias — View your own aliases',
      '!alias Jonathan Doe — View aliases for Jonathan Doe',
      '!aliases — List all registered players and their aliases in this group',
      '!setalias PK — Add alias "PK" for yourself in this group',
      '!setalias --global PK — Add global alias "PK" for yourself across all groups',
      '!setalias Jonathan Doe = JD — (Admin only for others) Add alias "JD" for Jonathan Doe',
      '!deletealias PK — Remove alias "PK"',
    ]
  },
  fullname: {
    title: '👤 Full Name & Rating Sync (!fullname)',
    description: "Sets a player's full name and automatically fetches their baseline rating from The Tennis Desk / TennisRecord.",
    usage: '!fullname <full name> (or !setfullname <player> = <full name>)',
    options: [
      '`<full name>` — Set your full name and automatically fetch your baseline rating from The Tennis Desk / TennisRecord',
      '`<player> = <full name>` — (Admin only) Set full name for another player'
    ],
    aliases: ['!fullname', '!setfullname'],
    examples: [
      '!fullname Roger Federer — Set your full name to Roger Federer',
      '!setfullname John = Johnathan Smith — (Admin only) Set full name for John'
    ]
  },
  maplid: {
    title: '🔗 Map Name & Phone Number to LID (!maplid)',
    description: 'Resolves one or more phone numbers to WhatsApp LIDs and saves their names under those LIDs in names.json (superadmin or group admin only).',
    usage: '!maplid <Name> = <Phone> [--group="<groupName>"] (or multi-line batch)',
    options: [
      '`<Name> = <Phone>` — Player name and phone number (supports `+countrycode`, 10-digit US numbers, `(408) 555-1234`, comma, or space-separated)',
      'Multi-line batch — Put each `<Name> = <Phone>` pair on its own line after `!maplid`',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!maplid', '!setlid', '!mapphone', '!linkphone'],
    examples: [
      '!maplid John Doe = +14085551234 — Map John Doe to his WhatsApp LID',
      '!maplid John Doe (408) 555-1234 — Map using a US 10-digit phone number',
      '!maplid John Doe = +14085551234 --group="SouthBay Tennis Group" — (DM) Map for a specific group',
      '!maplid\\nJohn Doe = +14085551234\\nJane Smith = +14085559876 — Batch map multiple players'
    ]
  },
  resolvename: {
    title: '🔍 Inspect Name Resolution (!resolvename)',
    description: 'Shows which player a name, alias, @mention, phone, or LID resolves to, which matching tier won (group alias > global alias > full name > last name > first name > display name), and any tied or overridden lower-priority matches (admin or superadmin only).',
    usage: '!resolvename <name|@mention|phone|lid> [--group="<groupName>"]',
    options: [
      '`<name|@mention|phone|lid>` — Player name, alias, @mention, phone number, or LID to test',
      '`[--group="<groupName>"]` — (DM only) Check name resolution within a specific group',
      '`[--global]` — (Superadmin DM only) Check name resolution globally across all groups'
    ],
    aliases: ['!resolvename', '!checkname', '!lookupname', '!findname', '!whois'],
    examples: [
      '!resolvename Alan — Check who "Alan" resolves to in the current group',
      '!resolvename Alan --group="SouthBay Tennis Group" — (DM) Check resolution of "Alan" in a specific group',
      '!resolvename Alan Smith --global — (Superadmin DM) Check global resolution across all groups'
    ]
  },
  stoppoll: {
    title: '🛑 Stop & Resume Poll (!stoppoll / !resumepoll)',
    description: 'Stops or resumes voting, reminders, and automatic court releases on a match poll without deleting the poll message.',
    usage: '!stoppoll [pollId] | !resumepoll [pollId]',
    options: [
      '`[pollId]` — Target specific poll ID to stop or resume voting on (defaults to latest active poll; creator or admin only)'
    ],
    aliases: ['!stoppoll', '!closepoll', '!resumepoll', '!reopenpoll', '!stop', '!resume', '!close', '!reopen'],
    examples: [
      '!stoppoll — Stop voting, reminders, and automatic court releases on the active poll (creator or admin only)',
      '!resumepoll — Reopen voting on the stopped poll (creator or admin only)'
    ]
  },
  reminders: {
    title: '⏰ Match Reminders & Quiet Hours (!remind / !forceremind / !pausereminders / !quiethours)',
    description: 'Manages automated upcoming match reminder notifications (sent at 64h, 32h, 16h, 8h, 4h, 2h, 1h before playtime) and per-group quiet hours windows.',
    usage: '!remind [pollId] [--force] | !forceremind [pollId] | !pausereminders [pollId] | !resumereminders [pollId] | !quiethours [group] [range|off]',
    options: [
      '`!remind [pollId|time]` (aliases: `!reminder`, `!sendreminder`, `!triggerreminder`, or reply/quote a poll) — Manually trigger an immediate reminder notification for active poll(s)',
      '`!forceremind [pollId|time]` (or `!remind [pollId|time] --force`) — Force send an immediate reminder notification even during quiet hours',
      '`!pausereminders [pollId]` — Pause automated match reminder notifications for active poll(s)',
      '`!resumereminders [pollId]` — Resume automated match reminder notifications for active poll(s)',
      '`!quiethours [group] [range|off]` — View or update reminder quiet hours window for the group (admin only to update; e.g. "10pm-7am", "22:00-07:00", or "off")'
    ],
    aliases: ['!pausereminders', '!pausereminder', '!resumereminders', '!resumereminder', '!remind', '!reminder', '!reminders', '!sendreminder', '!sendreminders', '!triggerreminder', '!remindpoll', '!silencereminders', '!unpausereminder', '!unpausereminders', '!quiethours', '!quiettime', '!reminderquiethours', '!setquiethours', '!setquiettime', '!forceremind', '!forcereminder', '!remindforce', '!sendreminderforce'],
    examples: [
      '!pausereminders — Pause reminders for active match poll(s)',
      '!resumereminders — Resume reminders for active match poll(s)',
      '!remind — Manually trigger an immediate reminder notification for active poll(s)',
      '!forceremind — Send an immediate reminder even during quiet hours',
      '!remind --force — Send reminder bypassing quiet hours window',
      '!quiethours — View current reminder quiet hours for this group',
      '!quiethours 10pm-7am — (Admin) Set quiet hours to 10:00 PM – 7:00 AM',
      '!quiethours 10:30pm to 6:30am — (Admin) Set quiet hours with minutes',
      '!quiethours Bot-testing 11pm-6am — (Admin) Set quiet hours for a specific group',
      '!quiethours off — (Admin) Disable quiet hours for the group'
    ]
  },
  cancelpoll: {
    title: '🗑️ Cancel & Clear Polls (!cancelpoll / !cancelallpolls / !clearallpolls)',
    description: 'Cancels the active match poll, releases any booked SCVCC courts, and deletes the message from WhatsApp, or clears polls from bot memory.',
    usage: '!cancelpoll [pollId] | !cancelallpolls | !clearallpolls',
    options: [
      '`!cancelpoll [pollId]` — Cancel active poll, release booked SCVCC courts, and delete the poll message from WhatsApp (creator or admin only)',
      '`!cancelallpolls` (or `!deleteallpolls`) — (Admin only) Cancel and delete all active polls in the group from WhatsApp, unpin them, and release booked SCVCC courts (does not delete recurring schedules)',
      '`!clearallpolls` — (Admin only) Clear all polls from bot state while preserving messages on WhatsApp'
    ],
    aliases: ['!cancelpoll', '!deletepoll', '!cancelallpolls', '!deleteallpolls', '!clearallpolls', '!clearpolls'],
    examples: [
      '!cancelpoll — Cancel active poll, release booked SCVCC courts, and delete from WhatsApp (creator or admin only)',
      '!cancelallpolls — (Admin only) Cancel all polls in the group, release courts, and delete them from WhatsApp',
      '!clearallpolls — (Admin only) Clear all polls from bot state (keeps polls on WhatsApp)'
    ]
  },
  pollstatus: {
    title: '🔍 Poll Status & Debugging (!pollstatus)',
    description: 'Shows live vote counts, voter identities, and status of match polls and recurring poll instances.',
    usage: '!pollstatus [day/date-range | all | pollId/scheduleId | recurring] | !activepolls | !upcomingpolls | !allpolls | !cleanuppolls',
    options: [
      '`(no args)` — Show polls whose creation or play time falls on today (current day)',
      '`[day / date-range]` — Filter to polls whose creation or play time falls on that day or date range (e.g. `yesterday`, `tomorrow`, `Dec 3`, `Dec 1-4`, `12/1 to 12/5`, `2026-12-01..2026-12-04`, `last 7 days`, `this weekend`)',
      '`[pollId/scheduleId]` — Target specific poll instance or recurring schedule by ID to inspect',
      '`recurring` (or `-r`) — Filter poll status to instances created from recurring schedules',
      '`active` (or `!activepolls`) — List all active, filled, or stopped match polls',
      '`upcoming` (or `!upcomingpolls`) — List match polls whose scheduled play time has not passed yet',
      '`all` (or `!pollstatus all` / `!allpolls`) — (Admin only) Show status of all polls across all chats in storage',
      '`!cleanuppolls` — (Admin only) Force cleanup sweep for expired polls (>2 weeks old)'
    ],
    aliases: ['!pollstatus', '!activepolls', '!upcomingpolls', '!allpolls', '!cleanuppolls', '!active', '!upcoming', '!activepollstatus', '!upcomingpollstatus', '!allpollstatus', '!pollstatusall'],
    examples: [
      '!pollstatus — Show polls created today or with play time today in this chat',
      '!pollstatus yesterday — Show polls created yesterday or with play time yesterday',
      '!pollstatus Dec 1-4 — Show polls created or playing between Dec 1 and Dec 4',
      '!pollstatus 12/1 to 12/5 — Show polls created or playing from Dec 1 to Dec 5',
      '!pollstatus rec_mujmt71n — Show the poll instance created from recurring schedule rec_mujmt71n',
      '!pollstatus recurring (or -r) — Filter status to polls created from recurring schedules',
      '!activepolls — List all active, filled, or stopped match polls across all groups',
      '!upcomingpolls — List match polls whose play time has not passed yet',
      '!pollstatus all — (Admin only) Show all polls in storage (also `!allpolls`)',
      '!cleanuppolls — (Admin only) Force cleanup sweep for expired polls'
    ]
  },
  releasecourt: {
    title: '🎾 Release Courts for Poll (!releasecourt / !releasecourts)',
    category: 'polls',
    description: 'Releases pre-booked courts for an active match poll, cancels the club reservation(s) with SCVCC, and adjusts the poll size accordingly. If all courts are released, the poll is stopped/deleted and the group is notified.',
    usage: '!releasecourt [pollId/when] <count/all> [--keep-size] | !releasecourt [pollId] [courtName] [--keep-size]',
    options: [
      '`[pollId/when]` — Target poll ID, schedule ID, or match time/name (e.g. "7pm", "Monday 7pm", "rec_1"). Auto-selects if only 1 active poll exists in the chat',
      '`<count>` — Number of courts to release (e.g. 1, 2). Sets poll size down accordingly',
      '`all` — Release all courts for the poll, stopping/deleting the poll and notifying the group',
      '`[courtName]` — Specific court to release (e.g. "Court 3", "ct 3")',
      '`[--keep-size]` — Release the court(s) without shrinking the poll size or closing/deleting the poll'
    ],
    aliases: ['!releasecourt', '!releasecourts', '!releasepollcourt', '!releasepollcourts'],
    examples: [
      '!releasecourt 1 — Release 1 court from the active poll and reduce spots',
      '!releasecourt all — Release all courts, stop/delete poll, and notify group',
      '!releasecourt 7pm 1 — Release 1 court from the 7pm match poll',
      '!releasecourt 7pm all — Release all courts from the 7pm match poll',
      '!releasecourt Court 3 — Release Court 3 specifically from the active poll',
      '!releasecourt Court 3 --keep-size — Release Court 3 while keeping the poll size unchanged',
      '!releasecourt rec_1 1 — Release 1 court for recurring schedule rec_1 instance'
    ]
  },
  pausecourtcancel: {
    title: '⏸️ Pause / Resume Poll Court Auto-Cancellation (!pausecourtcancel / !resumecourtcancel)',
    category: 'polls',
    description: 'Pauses or resumes automatic low-vote court cancellation on a posted match poll with booked courts (creator or admin only). When paused, low vote checkpoints and warning countdowns are bypassed so booked courts are held until resumed or manually released.',
    usage: '!pausecourtcancel [pollId/when|all] [--group="<groupName>"] | !resumecourtcancel [pollId/when|all] [--group="<groupName>"]',
    options: [
      '`[pollId/when]` — Target poll ID, schedule ID (e.g. "rec_1"), or match time/name (e.g. "7pm", "Monday 7pm"). Auto-selects if 1 poll with booked courts exists (or reply/quote a poll)',
      '`all` — (Admin only) Pause or resume automatic court cancellation for all active polls with booked courts in the chat',
      '`[--group="<groupName>"]` — (DM admin only) Target WhatsApp group name or JID'
    ],
    aliases: [
      '!pausecourtcancel', '!resumecourtcancel',
      '!pausecourtcancellation', '!resumecourtcancellation',
      '!pausecourtrelease', '!resumecourtrelease',
      '!pauseautorelease', '!resumeautorelease',
      '!unpausecourtcancel', '!unpausecourtrelease',
      '!holdcourts', '!unholdcourts',
      '!pauseallcourtcancel', '!resumeallcourtcancel',
      '!holdallcourts', '!unholdallcourts'
    ],
    examples: [
      '!pausecourtcancel — Pause automatic court cancellation for the active poll (auto-selects or reply to a poll)',
      '!pausecourtcancel 7pm — Pause automatic court cancellation for the 7pm poll',
      '!pausecourtcancel rec_1 — Pause automatic court cancellation for recurring schedule rec_1 instance',
      '!holdcourts — Alias to pause automatic court cancellation for the active poll',
      '!resumecourtcancel — Resume automatic court cancellation checkpoints for the active poll',
      '!pausecourtcancel all — (Admin only) Pause automatic court cancellation for all active polls in the chat',
      '!resumecourtcancel all — (Admin only) Resume automatic court cancellation for all paused polls in the chat',
      '!pausecourtcancel 7pm --group="SouthBay Tennis Group" — (DM Admin) Pause court cancellation for a specific group'
    ]
  },
  minkeepcourts: {
    title: '🛡️ Minimum Courts to Keep (!minkeepcourts)',
    category: 'polls',
    description: 'Sets or resets the minimum number of pre-booked courts protected from automatic low-vote court cancellation on a posted match poll (creator or admin only). Courts up to this floor remain kept through vote checkpoints and cutoff, while excess courts above the floor still cancel normally if votes stay low.',
    usage: '!minkeepcourts [pollId/when|all] <count|0|off|default> [--group="<groupName>"]',
    options: [
      '`[pollId/when]` — Target poll ID, schedule ID (e.g. "rec_1"), or match time/name (e.g. "7pm", "Monday 7pm"). Auto-selects if 1 poll with booked courts exists (or reply/quote a poll)',
      '`all` — (Admin only) Apply this floor to all active polls with booked courts in the chat',
      '`<count|0|off|default>` — Integer `0–20` (minimum courts to protect), `0`/`off` to disable protection (overrides any >0 group default), or `default`/`reset` to inherit schedule/group default',
      '`[--group="<groupName>"]` — (DM admin only) Target WhatsApp group name or JID'
    ],
    aliases: [
      '!minkeepcourts', '!keepmincourts', '!mincourtstokeep',
      '!setmincourts', '!setminkeepcourts', '!mincourts'
    ],
    examples: [
      '!minkeepcourts 1 — Protect at least 1 booked court from low-vote auto-cancellation on the active poll',
      '!minkeepcourts 7pm 2 — Protect at least 2 booked courts on the 7pm poll',
      '!minkeepcourts rec_1 1 — Protect at least 1 booked court on the active rec_1 instance',
      '!minkeepcourts off — Disable minimum courts floor (0) for the active poll, overriding group default',
      '!minkeepcourts default — Reset active poll back to schedule/group default',
      '!minkeepcourts all 1 — (Admin only) Protect at least 1 booked court on all active polls in the chat',
      '!minkeepcourts 7pm 1 --group="SouthBay Tennis Group" — (DM Admin) Set minimum courts to keep for a specific group'
    ]
  },
  setslots: {
    title: '🎯 Limit Poll Slots (!setslots)',
    description: 'Sets or limits the number of player slots for an active match poll, a specific time slot within a multi-time poll, or a future instance of a recurring poll schedule (e.g. for Friday, tomorrow, or a specific date) overriding any other settings, auto-calculations, court availability, or max court caps.',
    usage: '!setslots [pollId/scheduleId] <count/reset> | !setslots [scheduleId] [day/date] <count/reset/opt-in [N]> | !setslots [pollId] <slotTime> <count/unlimited/reset>',
    options: [
      '`[pollId/scheduleId]` — Target poll ID or recurring schedule ID (defaults to active poll, or chat\'s schedule if only 1 exists)',
      '`[day/date]` — For future recurring instances: day of week (e.g. "Friday"), date (e.g. "11/13", "2026-11-13"), "tomorrow", "next", or "all"',
      '`<count>` — Maximum player slot limit (e.g. 4, 8, 12, 16), "opt-in" for unlimited Yes/No poll, or "opt-in <N>" (e.g. `opt-in 8`) for a capped Yes/No poll. Overrides auto size and court calculations for future recurring instances',
      '`<slotTime> <count/unlimited>` — For multi-time polls: set or remove the player limit for a specific time slot (e.g. "9:30am 4")',
      '`reset` / `clear` / `none` / `unlimited` — Remove slot limit/override and revert to default schedule settings and calculations',
      '`all reset` — Remove all future instance slot overrides for a recurring schedule'
    ],
    aliases: ['!setslots', '!limitslots', '!setpollslots', '!limitsize', '!setsize', '!pollslots'],
    examples: [
      '!setslots 8 — Set slot limit on the active poll to 8 spots (auto-selects if 1 active poll)',
      '!setslots rec_1 Friday 8 — Set 8 slots for the upcoming Friday instance of rec_1',
      '!setslots Friday 8 — Set 8 slots for Friday on the chat\'s recurring schedule',
      '!setslots rec_1 11/13 12 — Set 12 slots for the Nov 13 instance of rec_1',
      '!setslots rec_1 Friday opt-in — Override Friday instance to Yes/No opt-in poll',
      '!setslots rec_1 Friday opt-in 8 — Override Friday instance to a Yes/No opt-in poll capped at 8 spots',
      '!setslots rec_1 Friday reset — Remove slot override for Friday and revert to default schedule settings',
      '!setslots rec_1 all reset — Clear all future instance slot overrides for rec_1',
      '!setslots 3EB05E96A2374C2FF716FE 4 — Set slot limit to 4 for specific poll ID',
      '!setslots 9:30am 4 — Set player limit to 4 for the 9:30 AM slot in an active multi-time poll',
      '!setslots 9:30am unlimited — Remove the player limit for the 9:30 AM slot in an active multi-time poll'
    ]
  },
  modifyinstance: {
    title: '✏️ Modify Poll Instance (!modifyinstance)',
    description: 'Modifies a specific active match poll or recurring poll instance (e.g. changing spots, time, courts, voting mode, or matchups). Deletes the older poll from WhatsApp and sends the updated poll (or updates flags in-place). Leaves future recurring schedule templates intact.',
    usage: '!modifyinstance <scheduleId/pollId> [size/auto/opt-in [size]] [when] [--courts-strategy=book|lookup|none] [--booking-duration=<30|60|90|120|default>] [--max-courts=<N>] [--min-keep-courts=<N|0|off|default>] [--skip-court=<court>] [--unskip-court=<court>] [--single-vote|--multi-vote] [--single-session|--independent-sessions] [--lineups=filled|fallback|manual|none] [--lineup-lead-time=<duration>] [--slot-check|--no-slot-check] [--pre-allocate-slots] [--reminders|--no-reminders] [--pin|--unpin] [--pin-duration=<24h|7d|30d|default>] [--unpin-at-closing-time|--no-unpin-at-closing-time] [--pre-book-courts=<N>] [--booking-players="..."] [--booking-court-preference="<order>"] [--look-around="<window>"]\n  (aliases: !modifypoll, !modifyrecurringinstance, !modifyrecurringpoll instance <id>)',
    options: [
      '`<scheduleId/pollId>` — Target poll ID or recurring schedule ID whose current active instance to modify',
      '`size`, `auto`, or `opt-in [size]` — Update player spots (2, 4, 8, 12, 16), "auto", "opt-in", or "opt-in <N>" (capped Yes/No poll)',
      '`when` / `time` — Update match day or start time(s) (e.g. "7:30pm", "tomorrow 6pm", "Saturday 8am, 9:30am")',
      '`--title="<title>"` — Set/update custom title for the poll instance (or `--no-title` / `--title=none` to clear)',
      '`--courts-strategy=book|lookup|none` — Update court handling strategy for this instance',
      '`--booking-court-preference="<order>"` (or `--court-preference="<order>"`) — Update court priority order for availability checks and bookings (e.g. "2, 3, 1", "Court 2, Court 3")',
      '`--skip-court=<court>` — Exclude a specific court (e.g. 3, 5, "Court 3") from advance booking and availability checks for this instance (or upcoming day/date)',
      '`--unskip-court=<court>` — Restore a previously skipped court for this instance (or upcoming day/date)',
      '`--max-courts=<N>` — Update maximum courts limit for auto-sized poll instance (e.g. 2, 3, or "none")',
      '`--min-keep-courts=<N|0|off|default>` (or `--no-min-keep-courts`) — Update minimum booked courts protected from automatic low-vote cancellation in-place (`0–20`, `0`/`off` disables, or `default` to reset)',
      '`--single-vote` / `--multi-vote` — Update voting mode for multi-time poll instance',
      '`--single-session` / `--independent-sessions` (or `--multi-session-mode=single_session|independent`) — Update session lineup mode in-place for multi-time poll instance',
      '`--lineups=filled|fallback|manual|none` — Update lineup generation mode: "filled", "fallback", "manual", or "none"',
      '`--lineup-lead-time=<duration>` — Update lead time before play time for lineup generation and reminders',
      '`--slot-check` / `--no-slot-check` — Enable or disable slot conflict checking in-place',
      '`--pre-allocate-slots` — Include pre-allocated court slots as named voting options',
      '`--reminders` / `--no-reminders` — Enable or disable match reminder notifications in-place for this poll instance',
      '`--pin` / `--unpin` (or `--no-pin`) — Pin or unpin this active poll instance in WhatsApp in-place',
      '`--pin-duration=<24h|7d|30d|default>` — Update WhatsApp pin duration for this instance (24h, 7d, 30d, or "default")',
      '`--unpin-at-closing-time` / `--no-unpin-at-closing-time` — Switch automatic unpin timing in-place between court closing time and play completion',

      '`--pre-book-courts=<N>` — Update number of courts to pre-book',
      '`--booking-players="..."` — Update roster of players for court booking',
      '`--booking-duration=<30|60|90|120|default>` (or `60min`, `1h`) — Update booking duration on this poll instance and any advance-booked SCVCC courts (or "default" to reset)',
      '`--look-around="<window>"` — Update or remove ("none") look-around search window'
    ],
    aliases: ['!modifyinstance', '!modifyrecurringinstance', '!modifypoll', '!editpoll', '!updatepoll', '!editinstance', '!updateinstance'],
    examples: [
      '!modifyinstance rec_1 12 7:30pm — Modify active poll instance created from rec_1 to 12 spots at 7:30 PM',
      '!modifyinstance rec_1 Friday 8 — Override the upcoming Friday instance of rec_1 to 8 slots',
      '!modifyinstance Friday 8 — Override Friday instance slots when only 1 recurring schedule in chat',
      '!modifyinstance Friday --skip-court 3 — Skip Court 3 for the upcoming Friday recurring instance or active poll',
      '!modifyinstance Friday --unskip-court 3 — Restore Court 3 for the upcoming Friday recurring instance or active poll',
      '!modifyinstance rec_1 Friday reset — Reset Friday instance slot override back to default calculations',
      '!modifyinstance rec_1 auto 6pm — Modify active poll instance to auto spots at 6:00 PM',
      '!modifyinstance rec_1 auto 7pm --max-courts=3 — Modify active instance to auto spots capped at 3 courts',
      '!modifyinstance rec_1 --booking-court-preference="2, 3, 1" — Update court priority order for the active poll instance',
      '!modifyinstance rec_1 opt-in — Modify active poll instance to Yes/No opt-in',
      '!modifyinstance rec_1 opt-in 8 — Modify active poll instance to a Yes/No opt-in poll capped at 8 spots',
      '!modifyinstance rec_1 8 --lineups=manual — Modify active poll instance to 8 spots with manual lineups',
      '!modifyinstance rec_1 --courts-strategy=lookup — Consider court availability for the active poll instance',
      '!modifyinstance rec_1 --min-keep-courts=1 — Protect at least 1 booked court on the active poll instance in-place',
      '!modifyinstance rec_1 --look-around=30m — Update look-around search window for active poll instance',
      '!modifypoll 3EB05E96A2374C2FF716FE 12 — Modify specific poll instance by its poll ID to 12 spots',
      '!modifypoll rec_1 --title="Friday Night Lights" — Update the custom title of an active poll instance',
      '!modifyinstance rec_1 --pin — Pin the active poll instance in WhatsApp in-place'
    ]
  },
  skipinstance: {
    title: '⏭️ Skip Recurring Poll Instance (!skipinstance)',
    description: 'Skips one or more specified upcoming instances (or the next N upcoming instances) of a recurring match poll schedule without pausing future schedules. If a poll instance was already created on WhatsApp, it is cancelled and deleted. Future instances will post automatically as scheduled.',
    usage: '!skipinstance [scheduleId] [count/day/date]\n  (aliases: !skipinstances, !skiprecurringinstance, !skiprecurringinstances, !skiprecurringpoll, !skiprecurring, !skippoll, !recurringpoll skip)',
    options: [
      '`[scheduleId]` — Target recurring schedule ID (optional if only 1 recurring schedule exists in chat)',
      '`[count]` — Number of upcoming instances to skip (e.g. 1, 2, 3)',
      '`[day/date]` — Specific day of week (e.g. "wednesday") or date (e.g. "10/25") to skip'
    ],
    aliases: ['!skipinstance', '!skipinstances', '!skiprecurringinstance', '!skiprecurringinstances', '!skiprecurringpoll', '!skiprecurring', '!skippoll'],
    examples: [
      '!skipinstance rec_1 — Skip the next upcoming instance of schedule rec_1',
      '!skipinstance rec_1 3 — Skip the next 3 upcoming instances of schedule rec_1',
      '!skipinstance 2 — Skip next 2 upcoming instances (if only 1 recurring schedule exists)',
      '!skipinstance rec_1 wednesday — Skip the Wednesday instance of schedule rec_1',
      '!skipinstance rec_1 10/25 — Skip the instance for Oct 25 on schedule rec_1',
      "!skipinstance — Skip next instance of the chat's recurring schedule (if only 1 exists)",
      '!unskipinstance rec_1 — Restore the first skipped instance of schedule rec_1',
      '!unskipinstance rec_1 all — Restore all skipped instances of schedule rec_1'
    ]
  },
  unskipinstance: {
    title: '▶️ Restore Skipped Poll Instance (!unskipinstance)',
    description: 'Restores one or more previously skipped instances (or all skipped instances) of a recurring match poll schedule so they will post automatically as scheduled.',
    usage: '!unskipinstance [scheduleId] [count/day/date/all]\n  (aliases: !unskiprecurringinstance, !unskiprecurringpoll, !unskiprecurring, !resumeskip, !recurringpoll unskip)',
    options: [
      '`[scheduleId]` — Target recurring schedule ID (optional if only 1 recurring schedule exists in chat)',
      '`[count]` — Number of skipped instances to restore (e.g. 1, 2)',
      '`[day/date]` — Specific day of week (e.g. "wednesday") or date to restore',
      '`all` — Restore all skipped instances for the schedule'
    ],
    aliases: ['!unskipinstance', '!unskiprecurringinstance', '!unskiprecurringpoll', '!unskiprecurring', '!resumeskip'],
    examples: [
      '!unskipinstance rec_1 — Restore the first skipped instance of schedule rec_1',
      '!unskipinstance rec_1 all — Restore all skipped instances of schedule rec_1',
      '!unskipinstance rec_1 2 — Restore the next 2 skipped instances of schedule rec_1',
      '!unskipinstance rec_1 wednesday — Restore the skipped Wednesday instance of schedule rec_1'
    ]
  },
  recurringpoll: {
    title: '🔁 Recurring Daily Polls (!recurringpoll)',
    description: 'Schedules and manages automated single-time or multi-time match polls that are posted to the group on specific days of the week or everyday. Schedules can be paused or resumed by the creator or group admins. Supports advance court pre-booking strategies (e.g. booking 7 days early at 7:00 AM), custom posting schedules (e.g. day before, hours before), court availability checks, look-around search windows, and automatic pairings.',
    usage: '!recurringpoll [size/auto/opt-in [size]] <matchTime / time1, time2, ...> [at <postTime>] [days] [--courts-strategy=book|lookup|none] [--booking-duration=<30|60|90|120>] [--max-courts=<N>] [--min-keep-courts=<N|0|off|default>] [--single-vote|--multi-vote] [--single-session|--independent-sessions] [--lineups=filled|fallback|manual|none] [--lineup-lead-time=<duration>] [--slot-check|--no-slot-check] [--pre-allocate-slots] [--reminders|--no-reminders] [--pin|--no-pin] [--pin-duration=<24h|7d|30d>] [--booking-strategy=advanced|standard] [--booking-schedule="<offset>"] [--pre-book-courts=<N>] [--booking-players="..."] [--booking-court-preference="<order>"] [--look-around="<window>"] [--start-date=<date>] [--end-date=<date>]\n  !modifyrecurringpoll <id> [size/auto/opt-in [size]] [matchTime] [at <postTime>] [days] ...\n  !modifyinstance <id> [size/auto/opt-in [size]] [time] (modify current active poll instance)\n  !recurringpolls | !recurringpoll status <id> | !recurringpoll advancedbookings [id]\n  !triggerrecurring [id] [day/date] [--force] (manually post missed or upcoming instance)\n  !pauserecurringpoll [id/all] [until <date>] (or !recurringpoll pause [id] [until <date>])\n  !resumerecurringpoll [id/all] (or !recurringpoll resume [id])\n  !cancelrecurringpoll <id> | !clearallrecurringpolls',
    options: [
      '`size`, `auto`, or `opt-in [size]` — Number of player spots (2, 4, 8, 12, 16), "auto" to calculate spots based on court availability, or `opt-in [N]` for a Yes/No poll (optionally capped at N players, 1–40). When court booking/lookup is enabled (--courts-strategy=book|lookup), a numerical size acts as the maximum cap and scales down if fewer booked, available, or tentative courts are found',
      '`<matchTime>` — Scheduled match play time (e.g. "7pm", "9:30am") or comma-separated multi-time slots (up to 12 slots; at 12 slots, "No / Can\'t play" is omitted — e.g. "8am, 9:30am, 4pm", "8:30am+, 7pm+" where `+` means that time or later, or "8:30am+(4), 9:30am(8)")',
      '`[at <postTime>]` — When to post the poll to the group (poll creation time; e.g. "at 8am", "at 1 day before at 6pm", "at 2h before", "at Sunday 6pm", or "7am on weekdays, 8am on weekends"; defaults to 8:00 AM on match day, or 7:00 PM evening before for morning matches)',
      '`[days]` — Days of the week to post (e.g. "everyday", "weekdays", "weekends", "mon-thu", "tue,thu")',
      '`--title="<title>"` — Optional custom title for polls created by this recurring schedule (or `--no-title` / `--title=none` when modifying to clear)',
      '`--courts-strategy=book|lookup|none` — Court handling strategy: "book" (pre-books courts before play time and checks court availability), "lookup" (checks court availability when posting recurring polls without pre-booking), or "none" (no court handling; default)',
      '`--booking-court-preference="<order>"` (or `--court-preference="<order>"`) — Preferred court numbers in priority order for availability checks and bookings (e.g. "2, 3, 1", "Court 2, Court 3")',
      '`--max-courts=<N>` — Maximum courts to use for auto-sized polls (includes pre-booked, tentative, and available; 4 slots/court)',
      '`--min-keep-courts=<N|0|off|default>` (or `--no-min-keep-courts`) — Default minimum booked courts to protect from low-vote auto-cancellation for polls created by this schedule (`0–20`, `0`/`off` disables, or `default` to reset)',
      '`--single-vote` / `--multi-vote` — For multi-time recurring polls: allow voters to select only one time slot (`--single-vote`) or multiple time slots (`--multi-vote`, default)',
      '`--single-session` / `--independent-sessions` (or `--multi-session-mode=single_session|independent`) — For multi-time recurring polls: generate each slot\'s lineup independently (`--independent-sessions`, default) or prevent a player from being placed into lineups across multiple time slots (`--single-session`)',
      '`--lineups=filled|fallback|manual|none` — Lineup generation mode: "filled" (auto-generate when full), "fallback" (auto-generate at lead time if no manual lineup posted; posts manual lineup infographic at lead time if posted), "manual" (read manual lineups from chat and post infographic at lead time), or "none" (disabled — no bot lineup parsing or generation)',
      '`--lineup-lead-time=<duration>` — Lead time before play time for fallback/manual lineup infographic and reminders (e.g. "30m", "1h"; default: 30m)',
      '`--slot-check` / `--no-slot-check` — Enable or disable slot conflict checking',
      '`--pre-allocate-slots` — Include pre-allocated court slots as named voting options (or pre-seed booked players into multi-time slots)',
      '`--reminders` / `--no-reminders` — Enable or disable automated match reminder notifications for poll instances (default: on for single-time polls, off for multi-time polls)',
      '`--pin` / `--no-pin` — Automatically pin each newly created poll instance in WhatsApp; automatically unpins when play completes (using court booking duration, or group playDuration if court booking is disabled)',
      '`--pin-duration=<24h|7d|30d|default>` — WhatsApp pin duration for each pinned instance (default: auto — 7d, or 30d if match is >7 days out)',
      '`--unpin-at-closing-time` / `--no-unpin-at-closing-time` — Unpin each pinned instance at court closing time (default: 10:00 PM PT; implies `--pin`) instead of when play completes',

      '`--pre-book-courts=<N>` — Number of courts to pre-book (e.g. 1 or 2; defaults to `--max-courts` if specified, otherwise group setting)',
      '`--booking-players="..."` — Comma-separated list of club member names to use for court reservations',
      '`--booking-strategy=advanced|standard` — Booking strategy: "advanced" (scheduled advance booking) or "standard" (instant booking when poll is posted)',
      '`--booking-schedule="<offset>"` — Advance booking trigger schedule (e.g. "-7days 7:00AM")',
      '`--booking-duration=<30|60|90|120|default>` (or `60min`, `1h`, `1.5h`, `2h`) — Court booking & availability check duration in minutes (valid: 30, 60, 90 [default], 120; "default" clears override)',
      '`--look-around="<window>"` — Time window to search for available/prebooked courts (e.g. "30m", "1 hour", "none" to remove)',
      '`--start-date=<date>` — Date when recurring schedule starts posting (e.g. "10/15/2026", "tomorrow")',
      '`--end-date=<date>` — Date after which recurring schedule stops posting (or "none" to remove)',
      '`!triggerrecurring [id] [day/date] [--force]` — Manually trigger and post a missed or upcoming recurring poll instance anytime (use `--force` to replace an existing active poll)'
    ],
    aliases: [
      '!recurringpoll', '!recurringpolls', '!advancedbookings', '!advancebookings', '!schedulepoll', '!scheduledpolls', '!dailypoll', '!dailypolls', '!everydaypoll', '!repeatingpoll',
      '!recurringoptinpoll', '!dailyoptinpoll', '!recurringyesnopoll', '!dailyyesnopoll',
      '!modifyrecurringpoll', '!editrecurringpoll', '!updaterecurringpoll', '!changerecurringpoll', '!modifyrecurring', '!editrecurring', '!updaterecurring',
      '!pauserecurringpoll', '!stoprecurringpoll', '!pauserecurring', '!stoprecurring', '!pauseallrecurring', '!stopallrecurring', '!pauserecurringpolls', '!stoprecurringpolls',
      '!resumerecurringpoll', '!startrecurringpoll', '!resumerecurring', '!startrecurring', '!resumeallrecurring', '!startallrecurring', '!resumerecurringpolls', '!startrecurringpolls',
      '!triggerrecurring', '!triggerrecurringpoll', '!postrecurring', '!postrecurringpoll', '!runrecurring', '!runrecurringpoll',
      '!cancelrecurringpoll', '!deleterecurringpoll', '!removerecurringpoll', '!clearrecurringpoll', '!clearallrecurringpolls', '!clearrecurringpolls', '!cancelallrecurringpolls', '!deleteallrecurringpolls', '!removeallrecurringpolls', '!clearallrecurring', '!cancelallrecurring'
    ],
    examples: [
      '!recurringpoll 4 8pm on weekdays at 8am --booking-strategy=advanced --booking-schedule="-7days 7:00AM" — 4-player weekday poll with advance court pre-booking 7 days early at 7:00 AM',
      '!recurringpoll auto 7pm mon-thu from 10/15/2026 to 11/15/2026 — Recurring poll starting on Oct 15 and ending on Nov 15',
      '!recurringpoll 4 7pm mon-thu --start-date=tomorrow --end-date=11/30/2026 — 4-player poll with start date and end date',
      '!recurringpoll 4 8am, 9:30am, 4pm on weekends at 1 day before at 6pm — Multi-time weekend recurring poll with 4 spots per slot',
      '!recurringpoll 4 8:30am+, 7pm+ on weekends at 1 day before at 6pm — Multi-time weekend recurring poll with "+" ("or later") slots',
      '!recurringpoll 8am(4), 9:30am(8) on saturday at 8am --single-vote — Multi-time recurring poll with custom slot limits and single-vote mode',
      '!recurringpoll auto 6:30pm mon-thu with look around of 1 hour — Weekday auto poll with 1-hour look-around search for courts',
      '!recurringpoll auto 7pm mon-thu — Auto poll (4, 8, or 12 spots based on courts) for 7:00 PM on Mon–Thu',
      '!recurringpoll auto 7pm mon-thu --max-courts=3 — Auto poll on Mon–Thu capped at 3 courts (maximum 12 slots)',
      '!recurringpoll auto 7pm mon-thu --courts-strategy=lookup --booking-court-preference="2, 3, 1" — Recurring poll prioritizing Court 2, then Court 3, then Court 1',
      '!recurringpoll 4 7pm mon-thu — 4-spot poll for 7:00 PM on Mon–Thu (posted at 8:00 AM, court check off by default)',
      '!recurringpoll 4 7pm mon-thu --courts-strategy=lookup — 4-spot poll considering SCVCC court availability',
      '!recurringpoll 4 7pm mon-thu --courts-strategy=book --pre-book-courts=1 — Automatically pre-book 1 court when poll is posted',
      '!recurringpoll auto 7pm mon-thu --pre-allocate-slots — Auto poll with pre-allocated court slots for Mon–Thu',
      '!recurringpoll 4 7pm mon-thu --no-reminders — 4-player weekday poll with match reminders disabled',
      '!recurringpoll 12 7pm at 8pm Mon-Thu --lineups=manual — 12-spot poll for Mon–Thu matches with manual lineups, posted evening before at 8pm',
      '!recurringpoll 4 7pm at 8am on weekdays — Post at 8am on weekdays for 7pm match',
      '!recurringpoll 4 9am on weekends — Post for 9am matches on Sat and Sun',
      '!recurringpoll 4 7pm at 1 day before at 6pm mon-thu — Post 1 day prior at 6:00 PM',
      '!recurringpoll opt-in 7pm mon, wed, fri — Opt-in Yes/No poll on Mon, Wed, Fri',
      '!recurringpoll opt-in 8 7pm mon, wed, fri — Yes/No opt-in poll capped at 8 spots on Mon, Wed, Fri',
      '!modifyrecurringpoll rec_1 --booking-strategy=advanced --booking-schedule="-7days 7:00AM" — Configure advance court pre-booking for schedule rec_1',
      '!modifyrecurringpoll rec_1 8 6pm at 7am mon-thu — Modify spots to 8, match time to 6pm, post time to 7am on Mon–Thu',
      '!modifyrecurringpoll rec_1 7:30pm — Update match time to 7:30 PM (automatically moves upcoming unposted advance bookings on SCVCC when possible)',
      '!modifyrecurringpoll rec_1 weekends — Update scheduled days to weekends',
      '!modifyrecurringpoll rec_1 --end-date=11/30/2026 — Set or update end date for schedule rec_1',
      '!modifyrecurringpoll rec_1 --end-date=none — Remove end date for schedule rec_1',
      '!modifyrecurringpoll rec_1 --pre-allocate-slots — Enable named slots for prebooked courts',
      '!modifyrecurringpoll rec_1 --look-around=30m — Update look-around window for schedule rec_1',
      '!modifyrecurringpoll rec_1 --look-around=none — Remove look-around window for schedule rec_1',
      '!modifyrecurringpoll rec_1 --max-courts=3 — Update maximum courts cap for schedule rec_1',
      '!modifyrecurringpoll rec_1 --min-keep-courts=1 — Protect at least 1 booked court from low-vote auto-cancellation on schedule rec_1',
      '!modifyrecurringpoll rec_1 --title="Weekday Doubles" — Set or update the custom title for schedule rec_1',
      '!recurringpoll 4 7pm mon-thu --pin — Create recurring poll that pins each new instance until play is completed',
      '!recurringpoll 4 7pm mon-thu --unpin-at-closing-time — Create recurring poll that pins each new instance until court closing time (default 10 PM PT)',
      '!modifyrecurringpoll rec_1 --pin — Enable pinning on existing recurring schedule rec_1',
      '!modifyinstance rec_1 12 7:30pm — Modify current active instance of rec_1 (leaves future schedule unchanged)',
      '!recurringpolls — List all active recurring schedules',
      '!recurringpoll status rec_1 — Show recurring schedule details for rec_1',
      '!recurringpoll advancedbookings — (Admin or poll creator only) Show upcoming advance court bookings tracked on recurring schedules',
      '!recurringpoll advancedbookings rec_1 — (Admin or poll creator only) Show advance court bookings for schedule rec_1',
      '!pauserecurringpoll rec_1 — Pause schedule rec_1 (or !recurringpoll pause rec_1)',
      '!pauserecurringpoll rec_1 until 10/25/2026 — Pause schedule rec_1 until Oct 25, 2026 (resumes automatically after date)',
      '!pauserecurringpoll rec_1 until Monday — Pause schedule rec_1 until next Monday',
      '!pauserecurringpoll all until 10/25 — (Admin only) Pause all recurring schedules until Oct 25',
      '!resumerecurringpoll rec_1 — Resume schedule rec_1 (or !recurringpoll resume rec_1)',
      '!skipinstance rec_1 3 — Skip the next 3 upcoming instances of schedule rec_1',
      '!unskipinstance rec_1 all — Restore all skipped instances of schedule rec_1',
      '!triggerrecurring rec_1 — Manually post the next missed or upcoming instance of rec_1 now',
      '!triggerrecurring rec_1 12/08 — Manually post the Dec 8 instance of rec_1 ahead of schedule',
      '!triggerrecurring rec_1 --force — Replace any existing active poll for that instance and re-post',
      '!pauserecurringpoll all — (Admin only) Pause all recurring schedules in the chat',
      '!resumerecurringpoll all — (Admin only) Resume all recurring schedules in the chat',
      '!cancelrecurringpoll rec_1 — Cancel schedule rec_1 (creator or admin only)',
      '!clearallrecurringpolls — (Admin only) Clear all recurring schedules'
    ]
  },
  weather: {
    title: '☀️ Hourly Weather Infographic (!weather)',
    description: 'Sends an hourly outdoor tennis weather infographic (°F, rain %, court dry-time, dew risk, wind + direction, UV, AQI, dusk/lights) highlighting active poll play time(s), or finds the best play windows.',
    usage: '!weather [best|weekend] [day] [time/range] [location] [--group="<groupName>"] | !weatheralerts [on|off|status] [--group="<groupName>"]',
    options: [
      '`best` / `weekend` — Ranks the best 2-hour outdoor tennis windows (next 5 days, weekend, or specified day)',
      '`[day]` — Optional day/date (e.g. tomorrow, Friday, 12/05, Dec 3); defaults to today (highlighting remaining play windows today, or current time to 10pm if none remain)',
      '`[time/range]` — Optional time or range (e.g. 6pm-8pm, 8:30am to 10am, 7pm) to inspect a custom window',
      '`[location]` — City/location name, configured court name (e.g. SCVCC), or lat/long coordinates (e.g. 37.2654, -122.0230); defaults to group/court location or "San Jose, CA"',
      '`!weatheralerts [on|off|status]` — View or toggle (admin only) proactive match-day adverse weather alerts',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID (also filters active/recurring poll highlights to that group)'
    ],
    aliases: ['!weather', '!forecast', '!weatheralerts'],
    examples: [
      '!weather — Hourly weather for today (around remaining play window, or current time to 10pm)',
      '!weather best — Ranked best 2-hour play windows over the next 5 days',
      '!weather weekend — Best outdoor tennis windows this Saturday & Sunday',
      '!weather 6pm-8pm — Hourly infographic highlighting 6:00 PM – 8:00 PM today',
      '!weather tomorrow 8am-10am — Hourly infographic for tomorrow 8:00 AM – 10:00 AM',
      '!weather Sunnyvale — Hourly infographic for Sunnyvale, CA',
      '!weather 37.2654, -122.0230 — Hourly infographic for exact court coordinates',
      '!forecast Friday 6:30pm-8pm Saratoga — Hourly infographic for Friday 6:30 PM – 8:00 PM in Saratoga',
      '!weatheralerts off — (Admin only) Pause proactive match-day weather alerts in this group'
    ]
  },
  certcheck: {
    title: '🔒 SSL Certificate Verification (!certstatus)',
    description: '(Admin only) Manages TennisRecord.com SSL certificate validation settings.',
    usage: '!certstatus | !suspendcert | !resumecert',
    options: [
      '`!certstatus` — Check current SSL certificate validation status for TennisRecord.com',
      '`!suspendcert` — (Admin only) Suspend certificate verification (allow expired SSL certs)',
      '`!resumecert` — (Admin only) Resume strict SSL certificate validation'
    ],
    aliases: ['!certstatus', '!certcheck', '!suspendcert', '!resumecert', '!sslstatus', '!suspendcertcheck', '!resumecertcheck'],
    examples: [
      '!certstatus — Check current SSL verification status',
      '!suspendcert — (Admin only) Suspend certificate verification (allow expired SSL certs)',
      '!resumecert — (Admin only) Resume strict SSL certificate validation'
    ]
  },
  groups: {
    title: '👥 Group List & IDs (!groups)',
    description: '(Superadmin only via DM) Lists all WhatsApp groups the bot is currently a participating member of, showing their display names, WhatsApp JIDs/LIDs, member counts, and configuration status.',
    usage: '!groups',
    options: [
      'No options — Lists all WhatsApp groups the bot is participating in with JIDs, LIDs, and member counts'
    ],
    aliases: ['!groups', '!listgroups', '!mygroups', '!getgroups', '!allgroups', '!groupids', '!grouplids'],
    examples: [
      '!groups — Show all participating WhatsApp groups with their names and JIDs'
    ]
  },
  superadmin: {
    title: '👑 Superadmin Group Management (!groupconfig / !setgroupconfig / !addgroup / !removegroup)',
    description: '(Superadmin only via DM) Manage WhatsApp group configurations, whitelist, and settings in groups.json.',
    usage: '!groupconfig [jid/name] | !addgroup <jid/name> [displayName] | !removegroup <jid/name> | !setgroupconfig <jid/name> <key=value>... | !courtconfig [system] | !setcourtconfig <system> <key=value>... | !pauseallcourtbookings | !resumeallcourtbookings',
    options: [
      '`!groupconfig [jid/name]` — View configuration for all groups or a specific group in groups.json',
      '`!addgroup <jid/name> [displayName]` — Add group to configuration and whitelist',
      '`!removegroup <jid/name>` — Remove group from configuration and whitelist',
      '`!setgroupconfig <jid/name> <key=value>...` — Configure group settings in groups.json',
      '`!pauseallcourtbookings` / `!resumeallcourtbookings` — Pause or resume court bookings across all groups',
      '`sport="tennis"|"pickleball"` — Primary sport for the group',
      '`alias="<shortName>"` — Short alias for referencing the group',
      '`courtBookingEnabled=true|false` — Enable or disable automated court bookings for the group',
      '`ratingProvider="thetennisdesk"|"tennisrecord"|"none"|"default"` — Primary dynamic rating provider for the group (`thetennisdesk` [The Tennis Desk, default, with TennisRecord fallback], `tennisrecord` [with The Tennis Desk fallback], `none` [disable lookups], or `default` to reset)',
      '`tennisRecordEnabled=true|false` — Legacy alias to enable or disable external rating fetches for the group (`false` sets `none`; set `default` to inherit global default)',
      '`defaultRating=<2.5-4.5>` — Default starting rating for unrated players or rating lookup fallbacks in the group (defaults to `3.0`; set `default` to inherit global default)',
      '`courtConfig="SCVCC"` — Court configuration identifier from `courts.json` (also provides weather location and closing time)',
      '`bookingStrategy="advanced"|"standard"` — Advance booking strategy',
      '`bookingSchedule="<offset>"` — Offset schedule for advance booking (e.g. "-7days 7:00AM")',
      '`preBookCourts=<N>` — Default number of courts to pre-book (e.g. 1 or 2)',
      '`maxCourts=<N>` — Default maximum courts cap for auto-sized polls in the group',
      '`bookingCourtPreference="2, 3, 1, 5, 6"` — Preferred court numbers in priority order',
      '`directCourtBookingAccounts="..."` — Comma-separated member names with club booking credentials',
      '`defaultBookingPlayers="..."` — Comma-separated player names used to fill bookings',
      '`notifications="..."` — WhatsApp LIDs/JIDs to notify on booking confirmations, cancellations, and player inactivity',
      '`inactivityPeriod=<N>` — Inactivity period in number of weeks (default: 12)',
      '`autoMatchups=true|false` — Auto-generate balanced pairings when poll fills',
      '`lineupGeneration="filled"|"fallback"|"manual"|"none"` — Default lineup generation mode for group polls',
      '`lineupLeadTime="<duration>"` — Default lead time before play time for fallback lineup generation and reminders (e.g. "30m", "1h")',
      '`multiSessionMode="independent"|"single_session"` — Default session lineup mode for multi-time polls (`independent` [default] or `single_session`)',
      '`multiVote=true|false` — Default voting mode for multi-time polls (`true` for multiple time slots, `false` for single time slot)',
      '`ignoredCourts="4, 5"` — Court numbers to exclude from availability checks',
      '`tentativeBookingTitles="..."` — Court booking titles (e.g. "Club Event, Clinic") treated as tentative if booked',
      '`clubClosedTitles="..."` — Court booking titles or regex patterns (e.g. "Club Closed, /Holiday/i") indicating the club is closed during that time',
      '`quietHours="10pm-7am"|"off"` — Group reminder quiet hours window (default: "22:00-07:00")',
      '`playDuration=<N|"90m"|"2h">` — Default play duration in minutes for court bookings and weather forecast chart play windows (default: 90 mins, valid: 15–720 mins; set `default` to reset)',
      '`lookAround="<window>"` — Default look-around search window for group polls (e.g. "30m", "1 hour")',
      '`leaderboardScoring="raw"|"scaled"|"elo"` — Leaderboard scoring mode (`raw` standard default, `scaled` rating-scaled win/loss, `elo` expected-vs-actual; set `default` to reset)',
      '`leaderboardMinSets=<N|"off"|"default">` (alias `leaderboardMinSet`) — Minimum decided sets required to rank ahead of provisional players on the leaderboard (`0–100`, default: `5`; `0` or `off` disables the threshold)',
      '`recurringPostGraceMinutes=<N|"90m"|"2h">` — Max minutes past scheduled post time before skipping late/failed recurring poll sweeps (default: 90; set `default` to reset)',
      '`chatHistoryRetentionDays=<N|"14d"|"2w">` — Chat message history retention period in days (`1–3650`, default: `14`; set `default` to reset)',
      '`pollStateRetentionDays=<N|"14d"|"2w">` — Poll state retention period in days for expired polls, poll messages, and slot overrides (`1–3650`, default: `14`; set `default` to reset)',
      '`scoresRetentionMonths=<N|"1m"|"2m">` — Scores and pair-history retention in calendar months (`0` = keep none, `1` = current + previous until posted [default], `2` = keep current + previous even after previous leaderboard posts until next month posts; set `default` to reset)',
      '`maxLlmCallsPerDay=<N|"unlimited"|"default">` — Maximum LLM (Claude) calls allowed per day (Pacific Time) for the group to control costs (`0` disables LLM calls, default: unlimited; set `default` to inherit global default)',
      '`minPlayersToKeepCourt=<2|3|4|"default">` — Minimum players needed on each doubles court to avoid auto-cancellation at release checkpoints (default: `3`; set to `2` so 2 votes keeps 1 court, 6 keeps 2 courts, 10 keeps 3 courts)',
      '`minCourtsToKeep=<N|"off"|"default">` — Minimum number of pre-booked courts protected from automatic low-vote court cancellation (`0–20`, default: `0` [disabled])',
      '`!courtconfig [system]` / `!setcourtconfig <system> <key=value>...` — View or update court system configuration in courts.json (e.g. `closingTime=9:30pm`, defaults to 10:00 PM)'
    ],
    aliases: ['!addgroup', '!removegroup', '!deletegroup', '!rmgroup', '!setgroupconfig', '!updategroupconfig', '!groupconfig', '!getgroupconfig'],
    examples: [
      '!groupconfig — View all configured groups in groups.json',
      '!groupconfig Bot-testing — View configuration for Bot-testing',
      '!addgroup Bot-testing — Add group to configuration and whitelist by name',
      '!addgroup 120363403838804497@g.us Bot-testing — Add group by JID with custom name',
      '!setgroupconfig Bot-testing sport=tennis courtBookingEnabled=true courtConfig=SCVCC — Update group settings',
      '!setgroupconfig Bot-testing ratingProvider=tennisrecord — Set primary rating provider to TennisRecord (with The Tennis Desk fallback)',
      '!setgroupconfig Bot-testing ratingProvider=none — Disable external rating lookups for the group',
      '!setgroupconfig Bot-testing defaultRating=3.5 — Set default starting rating to 3.5 for unrated players in the group',
      '!setgroupconfig Bot-testing bookingStrategy=advanced bookingSchedule="-7days 7:00AM" — Configure advance court pre-booking',
      '!setgroupconfig Bot-testing directCourtBookingAccounts="Pramod Immaneni, Conrad Rodricks, Kejal Patel" — Set club booking accounts',
      '!setgroupconfig Bot-testing defaultBookingPlayers="Ghufran Ahmed, Mausam Bhatt, Gaurav Puri" — Set player roster for bookings',
      '!setgroupconfig Bot-testing bookingCourtPreference="2, 3, 1, 5, 6" preBookCourts=1 — Set court preference order',
      '!setgroupconfig Bot-testing notifications="90611059302558@lid" — Set notification recipient',
      '!setgroupconfig Bot-testing inactivityPeriod=4 — Set inactivity period to 4 weeks',
      '!setgroupconfig Bot-testing multiSessionMode=single_session multiVote=true — Set default multi-time poll options',
      '!setgroupconfig Bot-testing playDuration=120 — Set default play duration to 120 minutes for court bookings and weather charts',
      '!setgroupconfig Bot-testing lookAround="30m" — Set default look-around window for group',
      '!setgroupconfig Bot-testing tentativeBookingTitles="Clinic, Team Practice" — Configure tentative court booking titles',
      '!setgroupconfig Bot-testing clubClosedTitles="Club Closed, /Holiday/i" — Configure club closed booking titles',
      '!setgroupconfig Bot-testing leaderboardScoring=scaled — Use rating-scaled leaderboard points for group',
      '!setgroupconfig Bot-testing leaderboardMinSets=6 — Require at least 6 sets to rank ahead of provisional players (use 0 or off to disable)',
      '!setgroupconfig Bot-testing recurringPostGraceMinutes=120 — Allow recurring poll retries up to 120 mins after scheduled post time',
      '!setgroupconfig Bot-testing chatHistoryRetentionDays=30 pollStateRetentionDays=21 scoresRetentionMonths=2 — Configure data retention periods for chat history, poll state, and scores/pair history',
      '!setgroupconfig Bot-testing maxLlmCallsPerDay=20 — Limit group to 20 LLM calls per day (use 0 to disable or unlimited to remove cap)',
      '!setgroupconfig Bot-testing minPlayersToKeepCourt=2 — Keep each doubles court if at least 2 players voted for it (2 keeps 1 court, 6 keeps 2 courts)',
      '!setgroupconfig Bot-testing minCourtsToKeep=1 — Protect at least 1 booked court from automatic low-vote court cancellation',
      '!setcourtconfig scvcc closingTime=9:30pm — Set closing time to 9:30 PM for scvcc in courts.json',
      '!removegroup Bot-testing — Remove group from configuration and whitelist'
    ]
  },
  reset: {
    title: '🔄 Reset Bot Memory (!reset)',
    description: '(Admin only) Clears bot conversation memory and recent group message logs.',
    usage: '!reset [--group="<groupName>"]',
    options: [
      '`[--group="<groupName>"]` — (DM admin only) Target WhatsApp group name or JID to clear memory and logs for',
      'No options — (Admin only) Clears bot conversation memory and recent message logs for the current chat'
    ],
    aliases: ['!reset'],
    examples: ['!reset', '!reset --group="Bot-testing" — (DM Admin) Clear memory and message logs for Bot-testing']
  },
  ping: {
    title: '🏓 Ping (!ping)',
    description: 'Checks bot connectivity and responsiveness.',
    usage: '!ping',
    options: [
      'No options — Checks bot connectivity and responsiveness (replies with "pong 🏓")'
    ],
    aliases: ['!ping'],
    examples: ['!ping — Replies with "pong 🏓"']
  },
  help: {
    title: '❓ Help (!help)',
    description: 'Displays the command menu or detailed usage and examples for a specific command.',
    usage: '!help [command]',
    options: [
      '`[command]` — Specific command name or alias to view detailed documentation, options, and examples for (e.g. "poll", "courts", "bookcourt")',
      'No options — View overview of all available commands grouped by category'
    ],
    aliases: ['!help'],
    examples: [
      '!help — View overview of all available commands',
      '!help poll — Detailed help for creating single-time and multi-time match polls',
      '!help recurringpoll — Detailed help for recurring poll schedules',
      '!help courts — Detailed help for SCVCC court availability',
      '!help bookcourt — Detailed help for direct court bookings',
      '!help pausecourtbookings — Detailed help for pausing & resuming court bookings',
      '!help superadmin — Detailed help for superadmin group settings'
    ]
  },
  activity: {
    title: '📊 Player Activity (!activity / !playeractivity)',
    description: 'Tracks and visualizes player engagement across Played (lineups or match scores), Voted (polls), and Messaged (chat). Shows a Multi-Channel Recency Timeline for groups (or a Club Health & Spotlight overview for >24 members), 3-Swimlane Weekly Activity Matrix for individual players, tier drill-downs, and `--text` fallback.',
    usage: '!activity [player | active|cooling|atrisk|inactive | --all] [page=<N>] [--text] [--group="<groupName>"] | !playeractivity [options]',
    options: [
      '`[player]` — Player name, alias, `me`, or @mention for a 3-Swimlane Weekly Activity Matrix & Inactivity Runway',
      '`active` / `cooling` / `atrisk` / `inactive` — Drill-down filters showing the Recency Timeline for that inactivity tier (<50%, 50–75%, 75–100%, 100%+)',
      '`--all` (`page=<N>`) — Full roster paginated 48-per-page grid for large groups (>24 members)',
      '`--text` (`-t`) — Returns plain text activity output instead of an infographic image',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!activity', '!playeractivity', '!lastactivity'],
    examples: [
      '!activity — Group Multi-Channel Recency Timeline (or Club Health & Spotlight for 25+ members)',
      '!activity Pramod — View 3-Swimlane Weekly Activity Matrix for Pramod',
      '!activity atrisk — View Recency Timeline filtered to 75% at-risk members',
      '!activity --all — View paginated full roster grid (48 members per page)',
      '!activity --text — View plain text Player Activity Log'
    ]
  },
  latestactivity: {
    title: '⏱️ Latest Activity Time (!latestactivity)',
    description: 'Provides a convenient way to get a single activity time which is the latest of all activity times (played via lineup or score report, voted, or messaged).',
    usage: '!latestactivity [player] [--text] [--group="<groupName>"] | !singleactivity [player] [--text]',
    options: [
      '`[player]` — Player name, alias, or `me` to query',
      '`--text` (`-t`) — Explicitly output plain text (default)',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID'
    ],
    aliases: ['!latestactivity', '!singleactivity'],
    examples: [
      '!latestactivity — List single latest activity timestamp for all players',
      '!latestactivity Alice — Get single latest activity time and type for Alice',
      '!latestactivity Alice --text — Output plain text latest activity'
    ]
  },
  inactiveplayers: {
    title: '💤 Inactive Players & Milestone Checks (!inactiveplayers / !checkinactivity)',
    description: 'Lists inactive players whose last activity time is before a configured time period for the group from the latest recorded activity time, or evaluates inactivity milestones (50% encouragement, 75% participation check, 100% inactive alert).',
    usage: '!inactiveplayers [period] [--text] [--group="<groupName>"] | !inactive [period] [--text] | !checkinactivity',
    options: [
      '`[period]` — Inactivity duration window (e.g. "30d", "60d", "4w", "12w", "1 month"; defaults to group configuration in groups.json or 12 weeks)',
      '`--text` (`-t`) — Explicitly output plain text (default)',
      '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID',
      '`!checkinactivity` (or `!inactivitycheck`) — Evaluate player inactivity milestones for the group and send 50% encouragement tags, 75% participation checks, and 100% inactive DM alerts'
    ],
    aliases: ['!inactiveplayers', '!inactive', '!inactiveplayer', '!checkinactivity', '!inactivitycheck'],
    examples: [
      '!inactiveplayers — List inactive players based on group configured period',
      '!inactive 30d — List players inactive for more than 30 days',
      '!inactive 60d --text — List inactive players in plain text',
      '!checkinactivity — Evaluate inactivity milestones for all group members'
    ]
  }
};

const COMMAND_ALIAS_MAP = {
  webcam: 'webcam', camera: 'webcam', courtcam: 'webcam', cam: 'webcam', courtwebcam: 'webcam', courtswebcam: 'webcam',
  bookings: 'bookings', courtbookings: 'bookings', booking: 'bookings', courtreservations: 'bookings', courtreservation: 'bookings', reservations: 'bookings', reservation: 'bookings', courtschedule: 'bookings',
  bookcourt: 'bookcourt', reservecourt: 'bookcourt', book: 'bookcourt', reserve: 'bookcourt',
  modifycourt: 'modifycourt', modifycourtbooking: 'modifycourt', modifybooking: 'modifycourt', modifyreservation: 'modifycourt', updatecourt: 'modifycourt', updatecourtbooking: 'modifycourt', updatebooking: 'modifycourt', updatereservation: 'modifycourt',
  cancelcourt: 'cancelcourt', cancelreservation: 'cancelcourt',
  mybookings: 'mybookings', myreservations: 'mybookings', mycourts: 'mybookings',
  pausecourtbookings: 'pausecourtbookings', pausecourtbooking: 'pausecourtbookings', pausecourts: 'pausecourtbookings', pausecourt: 'pausecourtbookings', pauseallcourtbookings: 'pausecourtbookings',
  resumecourtbookings: 'pausecourtbookings', resumecourtbooking: 'pausecourtbookings', resumecourts: 'pausecourtbookings', resumecourt: 'pausecourtbookings', resumeallcourtbookings: 'pausecourtbookings',
  courts: 'courts', court: 'courts', courtstatus: 'courts', courtavailability: 'courts', courtavail: 'courts',
  simulatepoll: 'simulatepoll', simpoll: 'simulatepoll', mockpoll: 'simulatepoll', testpoll: 'simulatepoll', dryrunpoll: 'simulatepoll',
  simulaterecurring: 'simulatepoll', simulaterecurringpoll: 'simulatepoll', simrecurring: 'simulatepoll', simrecurringpoll: 'simulatepoll',
  poll: 'poll', createpoll: 'poll', makepoll: 'poll', newpoll: 'poll', optinpoll: 'poll', yesnopoll: 'poll', createoptinpoll: 'poll', createyesnopoll: 'poll', multitimepoll: 'poll', multipoll: 'poll',
  matchups: 'matchups', matchup: 'matchups', draw: 'matchups', rematch: 'matchups',
  setlineup: 'setlineup', addlineup: 'setlineup', appendlineup: 'setlineup', updatelineup: 'setlineup',
  publishlineup: 'publishlineup', publishlineups: 'publishlineup', postlineup: 'publishlineup', postlineups: 'publishlineup',
  ballduty: 'ballduty', ballduties: 'ballduty',
  free: 'free', notfree: 'free', clearfree: 'free', avail: 'free', availability: 'free',
  score: 'score', scores: 'scores', result: 'score', results: 'scores', editscore: 'scores', updatescore: 'scores', deletescore: 'scores', removescore: 'scores', cancelscore: 'scores',
  leaderboard: 'leaderboard', standings: 'leaderboard',
  h2h: 'h2h', headtohead: 'h2h', rivalry: 'h2h',
  stats: 'stats', playerstats: 'stats', mycard: 'stats', card: 'stats',
  dailytrend: 'dailytrend', dailystats: 'dailytrend', trend: 'dailytrend',
  monthlytrend: 'monthlytrend', monthlystats: 'monthlytrend', monthly: 'monthlytrend',
  odds: 'odds', matchupodds: 'odds', winprob: 'odds',
  ratings: 'ratings', rating: 'ratings', setrating: 'ratings', myrating: 'ratings', resetrating: 'ratings', ratingreset: 'ratings', unsetrating: 'ratings', notennisrecord: 'ratings', unrated: 'ratings', norating: 'ratings', ratingprovider: 'ratings', setratingprovider: 'ratings', getratingprovider: 'ratings', refreshratings: 'ratings', tdconfig: 'ratings', tennisdesk: 'ratings', tennisdeskconfig: 'ratings', trconfig: 'ratings', tennisrecord: 'ratings', tennisrecordconfig: 'ratings', certstatus: 'ratings', certcheck: 'ratings', sslstatus: 'ratings', suspendcert: 'ratings', resumecert: 'ratings',
  alias: 'alias', aliases: 'alias', setalias: 'alias', addalias: 'alias', deletealias: 'alias', delalias: 'alias', removealias: 'alias', rmalias: 'alias',
  fullname: 'fullname', setfullname: 'fullname',
  maplid: 'maplid', setlid: 'maplid', mapphone: 'maplid', linkphone: 'maplid',
  resolvename: 'resolvename', checkname: 'resolvename', lookupname: 'resolvename', findname: 'resolvename', whois: 'resolvename',
  stoppoll: 'stoppoll', closepoll: 'stoppoll', stop: 'stoppoll', close: 'stoppoll', resumepoll: 'stoppoll', reopenpoll: 'stoppoll', resume: 'stoppoll', reopen: 'stoppoll',
  remind: 'reminders', reminders: 'reminders', reminder: 'reminders', sendreminder: 'reminders', sendreminders: 'reminders', triggerreminder: 'reminders', remindpoll: 'reminders', pausereminder: 'reminders', pausereminders: 'reminders', resumereminder: 'reminders', resumereminders: 'reminders', silencereminders: 'reminders', unpausereminder: 'reminders', unpausereminders: 'reminders', quiethours: 'reminders', quiettime: 'reminders', reminderquiethours: 'reminders', setquiethours: 'reminders', setquiettime: 'reminders', forceremind: 'reminders', forcereminder: 'reminders', remindforce: 'reminders', sendreminderforce: 'reminders',
  cancelpoll: 'cancelpoll', deletepoll: 'cancelpoll', cancelallpolls: 'cancelpoll', deleteallpolls: 'cancelpoll', cancelallpoll: 'cancelpoll', deleteallpoll: 'cancelpoll', clearallpolls: 'cancelpoll', clearpolls: 'cancelpoll',
  pollstatus: 'pollstatus', activepolls: 'pollstatus', active: 'pollstatus', upcomingpolls: 'pollstatus', upcoming: 'pollstatus', allpolls: 'pollstatus', cleanuppolls: 'pollstatus', activepollstatus: 'pollstatus', upcomingpollstatus: 'pollstatus', allpollstatus: 'pollstatus', pollstatusall: 'pollstatus',
  releasecourt: 'releasecourt', releasecourts: 'releasecourt', releasepollcourt: 'releasecourt', releasepollcourts: 'releasecourt',
  pausecourtcancel: 'pausecourtcancel', pausecourtcancels: 'pausecourtcancel', pausecourtcancellation: 'pausecourtcancel', pausecourtcancellations: 'pausecourtcancel', pausecourtrelease: 'pausecourtcancel', pausecourtreleases: 'pausecourtcancel', pauseautorelease: 'pausecourtcancel', pauseautoreleases: 'pausecourtcancel', holdcourt: 'pausecourtcancel', holdcourts: 'pausecourtcancel', pauseallcourtcancel: 'pausecourtcancel', pauseallcourtcancellation: 'pausecourtcancel', pauseallcourtrelease: 'pausecourtcancel', holdallcourts: 'pausecourtcancel',
  resumecourtcancel: 'pausecourtcancel', resumecourtcancels: 'pausecourtcancel', resumecourtcancellation: 'pausecourtcancel', resumecourtcancellations: 'pausecourtcancel', resumecourtrelease: 'pausecourtcancel', resumecourtreleases: 'pausecourtcancel', resumeautorelease: 'pausecourtcancel', resumeautoreleases: 'pausecourtcancel', unpausecourtcancel: 'pausecourtcancel', unpausecourtcancellation: 'pausecourtcancel', unpausecourtrelease: 'pausecourtcancel', unpauseautorelease: 'pausecourtcancel', unholdcourt: 'pausecourtcancel', unholdcourts: 'pausecourtcancel', resumeallcourtcancel: 'pausecourtcancel', resumeallcourtcancellation: 'pausecourtcancel', resumeallcourtrelease: 'pausecourtcancel', unholdallcourts: 'pausecourtcancel',
  minkeepcourts: 'minkeepcourts', minkeepcourt: 'minkeepcourts', minimumkeepcourts: 'minkeepcourts', keepmincourts: 'minkeepcourts', keepmincourt: 'minkeepcourts', mincourtstokeep: 'minkeepcourts', mincourttokeep: 'minkeepcourts', setmincourts: 'minkeepcourts', setmincourt: 'minkeepcourts', setminkeepcourts: 'minkeepcourts', setmincourtstokeep: 'minkeepcourts', mincourts: 'minkeepcourts', mincourt: 'minkeepcourts',
  setslots: 'setslots', limitslots: 'setslots', setpollslots: 'setslots', limitsize: 'setslots', setsize: 'setslots', pollslots: 'setslots',
  modifyinstance: 'modifyinstance', modifyrecurringinstance: 'modifyinstance', modifypoll: 'modifyinstance', editpoll: 'modifyinstance', updatepoll: 'modifyinstance', editinstance: 'modifyinstance', updateinstance: 'modifyinstance',
  skipinstance: 'skipinstance', skipinstances: 'skipinstance', skiprecurringinstance: 'skipinstance', skiprecurringinstances: 'skipinstance', skiprecurringpoll: 'skipinstance', skiprecurring: 'skipinstance', skippoll: 'skipinstance',
  unskipinstance: 'unskipinstance', unskiprecurringinstance: 'unskipinstance', unskiprecurringpoll: 'unskipinstance', unskiprecurring: 'unskipinstance', resumeskip: 'unskipinstance',
  recurringpoll: 'recurringpoll', recurringpolls: 'recurringpoll', schedulepoll: 'recurringpoll', scheduledpolls: 'recurringpoll', dailypoll: 'recurringpoll', dailypolls: 'recurringpoll', everydaypoll: 'recurringpoll', repeatingpoll: 'recurringpoll',
  recurringoptinpoll: 'recurringpoll', dailyoptinpoll: 'recurringpoll', recurringyesnopoll: 'recurringpoll', dailyyesnopoll: 'recurringpoll',
  modifyrecurringpoll: 'recurringpoll', editrecurringpoll: 'recurringpoll', updaterecurringpoll: 'recurringpoll', changerecurringpoll: 'recurringpoll', modifyrecurring: 'recurringpoll', editrecurring: 'recurringpoll', updaterecurring: 'recurringpoll',
  cancelrecurringpoll: 'recurringpoll', deleterecurringpoll: 'recurringpoll', removerecurringpoll: 'recurringpoll', clearrecurringpoll: 'recurringpoll', clearallrecurringpolls: 'recurringpoll', clearrecurringpolls: 'recurringpoll', cancelallrecurringpolls: 'recurringpoll', deleteallrecurringpolls: 'recurringpoll', removeallrecurringpolls: 'recurringpoll', clearallrecurring: 'recurringpoll', cancelallrecurring: 'recurringpoll',
  pauserecurringpoll: 'recurringpoll', stoprecurringpoll: 'recurringpoll', pauserecurring: 'recurringpoll', stoprecurring: 'recurringpoll', pauseallrecurring: 'recurringpoll', stopallrecurring: 'recurringpoll', pauserecurringpolls: 'recurringpoll', stoprecurringpolls: 'recurringpoll',
  resumerecurringpoll: 'recurringpoll', startrecurringpoll: 'recurringpoll', resumerecurring: 'recurringpoll', startrecurring: 'recurringpoll', resumeallrecurring: 'recurringpoll', startallrecurring: 'recurringpoll', resumerecurringpolls: 'recurringpoll', startrecurringpolls: 'recurringpoll',
  triggerrecurring: 'recurringpoll', triggerrecurringpoll: 'recurringpoll', postrecurring: 'recurringpoll', postrecurringpoll: 'recurringpoll', runrecurring: 'recurringpoll', runrecurringpoll: 'recurringpoll',
  weather: 'weather', forecast: 'weather', weatheralerts: 'weather', weatheralert: 'weather',
  certcheck: 'certcheck', certstatus: 'certcheck', suspendcert: 'certcheck', resumecert: 'certcheck', sslstatus: 'certcheck', suspendcertcheck: 'certcheck', resumecertcheck: 'certcheck',
  groups: 'groups', listgroups: 'groups', mygroups: 'groups', getgroups: 'groups', allgroups: 'groups', groupids: 'groups', grouplids: 'groups',
  superadmin: 'superadmin', groupconfig: 'superadmin', setgroupconfig: 'superadmin', updategroupconfig: 'superadmin', getgroupconfig: 'superadmin', addgroup: 'superadmin', removegroup: 'superadmin', deletegroup: 'superadmin', rmgroup: 'superadmin', courtconfig: 'superadmin', getcourtconfig: 'superadmin', setcourtconfig: 'superadmin', updatecourtconfig: 'superadmin',
  activity: 'activity', playeractivity: 'activity', lastactivity: 'activity',
  latestactivity: 'latestactivity', singleactivity: 'latestactivity',
  inactiveplayers: 'inactiveplayers', inactive: 'inactiveplayers', inactiveplayer: 'inactiveplayers', checkinactivity: 'inactiveplayers', inactivitycheck: 'inactiveplayers',
  reset: 'reset', ping: 'ping', help: 'help'
};

const SUPERADMIN_TOPIC_KEYS = new Set(['groups', 'superadmin']);
const COURT_TOPIC_KEYS = new Set([
  'bookings', 'bookcourt', 'modifycourt', 'cancelcourt', 'mybookings',
  'pausecourtbookings', 'webcam', 'courts', 'releasecourt', 'pausecourtcancel', 'minkeepcourts'
]);
const ADMIN_ONLY_ALIASES = new Set([
  'clearfree',
  'cancelallpolls', 'deleteallpolls', 'cancelallpoll', 'deleteallpoll', 'clearallpolls', 'clearpolls',
  'allpolls', 'allpollstatus', 'pollstatusall', 'cleanuppolls',
  'pauseallcourtcancel', 'pauseallcourtcancellation', 'pauseallcourtrelease', 'holdallcourts',
  'resumeallcourtcancel', 'resumeallcourtcancellation', 'resumeallcourtrelease', 'unholdallcourts',
  'clearallrecurringpolls', 'clearrecurringpolls', 'cancelallrecurringpolls', 'deleteallrecurringpolls', 'removeallrecurringpolls', 'clearallrecurring', 'cancelallrecurring',
  'pauseallrecurring', 'stopallrecurring', 'pauserecurringpolls', 'stoprecurringpolls',
  'resumeallrecurring', 'startallrecurring', 'resumerecurringpolls', 'startrecurringpolls',
  'refreshratings',
  'setratingprovider',
  'suspendcert', 'suspendcertcheck', 'resumecert', 'resumecertcheck'
]);
const SUPERADMIN_ONLY_ALIASES = new Set([
  'pauseallcourtbookings', 'resumeallcourtbookings'
]);
const TENNIS_RECORD_ALIASES = new Set([
  'refreshratings', 'tdconfig', 'tennisdesk', 'tennisdeskconfig', 'trconfig', 'tennisrecord', 'tennisrecordconfig',
  'certstatus', 'certcheck', 'sslstatus', 'suspendcert', 'suspendcertcheck', 'resumecert', 'resumecertcheck'
]);

function normalizeCapabilities(optionsOrIsSuperAdmin = false) {
  if (typeof optionsOrIsSuperAdmin === 'boolean') {
    // Legacy signature: helpText(cmd, isSuperAdmin) preserves full admin/feature output, gated by isSuperAdmin
    return {
      isSuperAdmin: optionsOrIsSuperAdmin,
      isAdmin: true,
      isGroup: true,
      isDM: true,
      courtBookingEnabled: true,
      tennisRecordEnabled: true
    };
  }
  if (optionsOrIsSuperAdmin && typeof optionsOrIsSuperAdmin === 'object') {
    const isSuperAdmin = Boolean(optionsOrIsSuperAdmin.isSuperAdmin);
    const isGroup = optionsOrIsSuperAdmin.isGroup !== undefined ? Boolean(optionsOrIsSuperAdmin.isGroup) : true;
    const isDM = optionsOrIsSuperAdmin.isDM !== undefined ? Boolean(optionsOrIsSuperAdmin.isDM) : !isGroup;
    const isAdmin = isSuperAdmin || (optionsOrIsSuperAdmin.isAdmin !== undefined ? Boolean(optionsOrIsSuperAdmin.isAdmin) : false);
    const courtBookingEnabled = optionsOrIsSuperAdmin.courtBookingEnabled !== undefined
      ? Boolean(optionsOrIsSuperAdmin.courtBookingEnabled)
      : true;
    const tennisRecordEnabled = optionsOrIsSuperAdmin.tennisRecordEnabled !== undefined
      ? Boolean(optionsOrIsSuperAdmin.tennisRecordEnabled)
      : true;
    return {
      isSuperAdmin,
      isAdmin,
      isGroup,
      isDM,
      courtBookingEnabled,
      tennisRecordEnabled
    };
  }
  return {
    isSuperAdmin: false,
    isAdmin: true,
    isGroup: true,
    isDM: true,
    courtBookingEnabled: true,
    tennisRecordEnabled: true
  };
}

function isTopicAvailable(topicKey, caps) {
  if (!topicKey || !COMMAND_HELP[topicKey]) return false;
  if (SUPERADMIN_TOPIC_KEYS.has(topicKey)) {
    return caps.isSuperAdmin && caps.isDM;
  }
  if (COURT_TOPIC_KEYS.has(topicKey) && !caps.courtBookingEnabled) {
    return false;
  }
  if (topicKey === 'pausecourtbookings') {
    return caps.courtBookingEnabled && caps.isAdmin;
  }
  if (topicKey === 'modifycourt') {
    return caps.courtBookingEnabled && (caps.isGroup || caps.isAdmin);
  }
  if (topicKey === 'poll') {
    return caps.isGroup || caps.isAdmin;
  }
  if (topicKey === 'reset') {
    return caps.isAdmin;
  }
  if (topicKey === 'maplid') {
    return caps.isAdmin;
  }
  if (topicKey === 'resolvename') {
    return caps.isAdmin;
  }
  if (topicKey === 'certcheck') {
    return caps.tennisRecordEnabled;
  }
  return true;
}

function isAliasAvailable(cleanCmd, topicKey, caps) {
  if (!isTopicAvailable(topicKey, caps)) return false;
  if (SUPERADMIN_ONLY_ALIASES.has(cleanCmd) && !caps.isSuperAdmin) return false;
  if (ADMIN_ONLY_ALIASES.has(cleanCmd) && !caps.isAdmin) return false;
  if (TENNIS_RECORD_ALIASES.has(cleanCmd) && !caps.tennisRecordEnabled) return false;
  if ((cleanCmd === 'advancedbookings' || cleanCmd === 'advancebookings') && !caps.courtBookingEnabled) return false;
  return true;
}

function stripGroupFlagFromText(str) {
  return String(str || '')
    .replace(/\s*\[--group="[^"]+"\]/g, '')
    .replace(/\s*--group="[^"]+"/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function stripOptionsMatching(options, patterns) {
  return options.filter((opt) => {
    const text = typeof opt === 'string' ? opt : `${opt?.flag || opt?.name || opt?.option || ''} ${opt?.description || opt?.desc || ''}`;
    return !patterns.some((re) => re.test(text));
  });
}

function stripFlagTokens(usageStr, tokens) {
  let out = String(usageStr || '');
  for (const re of tokens) {
    out = out.replace(re, '');
  }
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\s+\|/g, ' |').trim();
}

function buildCommandHelpData(topicKey, caps) {
  const base = COMMAND_HELP[topicKey];
  if (!base) return null;

  const item = {
    ...base,
    options: Array.isArray(base.options) ? [...base.options] : [],
    aliases: Array.isArray(base.aliases) ? [...base.aliases] : [],
    examples: Array.isArray(base.examples) ? [...base.examples] : []
  };

  const isCourtOptionPattern = [
    /--courts-strategy/i,
    /--booking-court-preference/i,
    /--skip-court/i,
    /--unskip-court/i,
    /--max-courts/i,
    /--min-keep-courts/i,
    /--min-courts-to-keep/i,
    /--keep-min-courts/i,
    /--no-min-keep-courts/i,
    /--pre-allocate-slots/i,
    /--pre-book-courts/i,
    /--booking-players/i,
    /--booking-strategy/i,
    /--booking-schedule/i,
    /--booking-duration/i,
    /--look-around/i
  ];

  if (topicKey === 'bookings' || topicKey === 'bookcourt' || topicKey === 'webcam' || topicKey === 'courts') {
    if (!caps.isDM) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
    }
  } else if (topicKey === 'h2h' || topicKey === 'stats' || topicKey === 'dailytrend' || topicKey === 'monthlytrend' || topicKey === 'odds' || topicKey === 'leaderboard' || topicKey === 'ballduty' || topicKey === 'setlineup' || topicKey === 'publishlineup' || topicKey === 'activity' || topicKey === 'latestactivity' || topicKey === 'inactiveplayers') {
    if (!caps.isDM) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
  } else if (topicKey === 'mybookings') {
    if (!caps.isDM) {
      item.usage = '!mybookings';
      item.options = ['No options — View your upcoming club court reservations'];
    }
  } else if (topicKey === 'modifycourt') {
    if (!caps.isDM || !caps.isAdmin) {
      item.description = item.description.replace(/\s*Group admins can pass a group name or JID to modify bookings for a specific group\./, '');
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
  } else if (topicKey === 'cancelcourt') {
    if (!caps.isDM || !caps.isAdmin) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
    }
  } else if (topicKey === 'pausecourtcancel') {
    if (!caps.isDM || !caps.isAdmin) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
    if (!caps.isAdmin) {
      item.usage = item.usage.replace(/\|all\]/g, ']');
      item.options = stripOptionsMatching(item.options, [/^`all`/i]);
      item.aliases = item.aliases.filter((a) => !ADMIN_ONLY_ALIASES.has(a.replace(/^!/, '').toLowerCase()));
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
  } else if (topicKey === 'minkeepcourts') {
    if (!caps.isDM || !caps.isAdmin) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
    if (!caps.isAdmin) {
      item.usage = item.usage.replace(/\|all\]/g, ']');
      item.options = stripOptionsMatching(item.options, [/^`all`/i]);
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
  } else if (topicKey === 'pausecourtbookings') {
    if (!caps.isSuperAdmin) {
      item.description = 'Pauses or resumes court bookings for a group (group admins or superadmin). When paused, automatic court pre-bookings and direct court bookings are suspended while preserving existing venue configurations.';
      item.usage = '!pausecourtbookings [group] | !resumecourtbookings [group]\n  (aliases: !pausecourts, !resumecourts)';
      item.options = stripOptionsMatching(item.options, [/^`all`/i]);
      item.aliases = item.aliases.filter((a) => !/^!(?:pause|resume)allcourtbookings$/i.test(a));
      item.examples = item.examples.filter((ex) => !/\(Superadmin only\)/i.test(ex));
    }
  } else if (topicKey === 'poll') {
    if (!caps.courtBookingEnabled) {
      item.description = 'Creates a match scheduling WhatsApp poll for fixed spots (2, 4, 8, 12, 16), Yes/No opt-in (unlimited or capped with `opt-in [size]`), or multi-time slots (same-day or multi-day with optional per-slot limits). Supports specifying a future poll creation time using the at option (e.g. at 8am, at 1 day before at 6pm, at Friday 6pm).';
      item.usage = stripFlagTokens(item.usage, [
        /\[size\/auto\/opt-in \[size\]\]/g,
        /\[for <N>\/auto\]/g,
        /\[--courts-strategy=[^\]]+\]/g,
        /\[--booking-duration=[^\]]+\]/g,
        /\[--booking-court-preference=[^\]]+\]/g,
        /\[--max-courts=[^\]]+\]/g,
        /\[--min-keep-courts=[^\]]+\]/g,
        /\[--pre-allocate-slots\]/g,
        /\[--pre-book-courts=[^\]]+\]/g,
        /\[--booking-players=[^\]]+\]/g,
        /\[--booking-strategy=[^\]]+\]/g,
        /\[--booking-schedule=[^\]]+\]/g,
        /\[--look-around=[^\]]+\]/g
      ])
        .replace('!poll [when', '!poll [size/opt-in [size]] [when')
        .replace('create a poll [when]', 'create a poll [for <N>] [when]');
      item.options = stripOptionsMatching(item.options, isCourtOptionPattern).map((opt) => {
        if (/^`size`, `auto`/.test(opt)) {
          return '`size` or `opt-in [size]` — Number of player spots (2 for singles, 4/8/12/16 for doubles), or `opt-in [N]` for a Yes/No poll (optionally capped at N players, 1–40; stays a single Yes/No poll even for >12). Leave empty for an unlimited Yes/No opt-in poll (or unlimited per-slot capacity in multi-time polls)';
        }
        if (/^`--pin`/.test(opt)) {
          return '`--pin` / `--no-pin` — Pin the created poll message in the WhatsApp chat; automatically unpins when play is completed (using group playDuration; pin default: off)';
        }
        return opt;
      });
      item.examples = item.examples.filter((ex) =>
        !/\bauto\b|--courts-strategy|--pre-book-courts|--pre-allocate-slots|--max-courts|--min-keep-courts|--look-around|look around|with players|\b60min\b/i.test(ex)
      );
    }
  } else if (topicKey === 'simulatepoll') {
    if (!caps.isDM) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
    }
    if (!caps.courtBookingEnabled) {
      item.description = 'Generates a mock throwaway WhatsApp match poll that is not tracked, recorded, or saved anywhere, allowing you to preview how the poll will look for a given day, multi-time schedule, or future date.';
      item.usage = stripFlagTokens(item.usage, [
        /\/auto/g,
        /\[--courts-strategy=[^\]]+\]/g,
        /\[--booking-duration=[^\]]+\]/g,
        /\[--max-courts=[^\]]+\]/g,
        /\[--min-keep-courts=[^\]]+\]/g,
        /\[--pre-allocate-slots\]/g,
        /\[--look-around=[^\]]+\]/g
      ]);
      item.options = stripOptionsMatching(item.options, isCourtOptionPattern).map((opt) => {
        if (/^`\[size\/auto\/opt-in/.test(opt)) {
          return '`[size/opt-in [size]]` — Number of spots (2, 4, 8, 12, 16), or `opt-in [N]` for an uncapped or N-spot capped Yes/No poll';
        }
        if (/^`\[--group=/.test(opt)) {
          return '`[--group="<groupName>"]` — (DM only) Target WhatsApp group name or JID for group settings and recurring schedules';
        }
        return opt;
      });
      item.examples = item.examples.filter((ex) =>
        !/\bauto\b|--look-around|check court slots/i.test(ex)
      );
    }
  } else if (topicKey === 'free') {
    if (!caps.isAdmin) {
      item.usage = '!free [when] | !notfree';
      item.options = stripOptionsMatching(item.options, [/^`!clearfree`/i]);
      item.aliases = item.aliases.filter((a) => a !== '!clearfree');
      item.examples = item.examples.filter((ex) => !/^!clearfree\b/i.test(ex));
    }
  } else if (topicKey === 'ratings') {
    if (!caps.tennisRecordEnabled) {
      item.usage = item.usage.replace(/\s*\|\s*!refreshratings(?:\s+\[--all\])?(?:\s+\[--group="[^"]+"\])?/g, '');
      item.options = stripOptionsMatching(item.options, [/^`!(?:refreshratings\b|tdconfig|trconfig|certstatus)/i]).map((opt) => {
        if (/^`!resetrating/.test(opt)) {
          return opt.replace(/baseline The Tennis Desk \/ TennisRecord rating/g, 'group default rating');
        }
        if (/^`!unsetrating/.test(opt)) {
          return '`!unsetrating [player] [rating]` — Mark player as unrated / excluded from automatic rating sync (sets group default rating or optional rating)';
        }
        return opt;
      });
      item.aliases = item.aliases.filter((a) => !['!notennisrecord', '!refreshratings', '!tdconfig', '!tennisdesk', '!trconfig', '!tennisrecord', '!certstatus', '!certcheck', '!sslstatus', '!suspendcert', '!resumecert'].includes(a));
      item.examples = item.examples
        .filter((ex) => !/^!(?:refreshratings|tdconfig|trconfig)\b/i.test(ex))
        .map((ex) => ex.replace(/baseline The Tennis Desk \/ TennisRecord rating/g, 'group default rating'));
    }
    if (!caps.isAdmin) {
      item.usage = '!ratings | !setrating <rating> | !resetrating | !unsetrating [rating] | !ratingprovider';
      item.options = stripOptionsMatching(item.options, [
        /^`!setrating <player>/i,
        /^`!refreshratings\b/i
      ]).map((opt) => {
        if (/^`!resetrating/.test(opt)) {
          return caps.tennisRecordEnabled
            ? '`!resetrating` — Reset your own rating to baseline The Tennis Desk / TennisRecord rating'
            : '`!resetrating` — Reset your own rating to group default rating';
        }
        if (/^`!unsetrating/.test(opt)) {
          return caps.tennisRecordEnabled
            ? '`!unsetrating [rating]` — Mark yourself as excluded from external rating lookups (pauses automatic updates; sets group default rating or optional rating)'
            : '`!unsetrating [rating]` — Reset your own rating to group default rating or optional rating';
        }
        if (/^`!ratingprovider/.test(opt)) {
          return '`!ratingprovider` — View the active rating provider for the group';
        }
        return opt;
      });
      item.aliases = item.aliases.filter((a) => !['!refreshratings', '!setratingprovider', '!suspendcert', '!resumecert'].includes(a));
      item.examples = item.examples.filter((ex) =>
        !/\(Admin only\)/i.test(ex) && !/^!unsetrating\s+John\b/i.test(ex)
      );
    }
    if (!caps.isDM) {
      item.usage = item.usage.replace(/\s+\[--group="[^"]+"\]/g, '');
      item.options = item.options.map((opt) =>
        /^`!refreshratings\b/i.test(opt)
          ? '`!refreshratings [--all]` — (Admin only) Force refresh this group\'s player ratings (`--all` retries paused profiles)'
          : (/^`!ratingprovider/i.test(opt) ? stripGroupFlagFromText(opt) : opt)
      );
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
  } else if (topicKey === 'alias') {
    if (!caps.isAdmin) {
      item.usage = item.usage.replace(/\s*\|\s*!setalias \[--global\] <name> = <alias>/g, '');
      item.options = stripOptionsMatching(item.options, [/^`!setalias <player> = <alias>`/i]);
      item.examples = item.examples.filter((ex) => !/\(Admin only/i.test(ex));
    }
    if (!caps.isDM) {
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
    }
  } else if (topicKey === 'fullname') {
    if (!caps.tennisRecordEnabled) {
      item.title = '👤 Full Name (!fullname)';
      item.description = "Sets a player's full name.";
      item.options = item.options.map((opt) =>
        /^`<full name>`/.test(opt) ? '`<full name>` — Set your full name' : opt
      );
    }
    if (!caps.isAdmin) {
      item.usage = '!fullname <full name>';
      item.options = stripOptionsMatching(item.options, [/^`<player> = <full name>`/i]);
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
  } else if (topicKey === 'reminders') {
    if (!caps.isDM) {
      item.usage = item.usage.replace('!quiethours [group] [range|off]', '!quiethours [range|off]');
      item.examples = item.examples.filter((ex) => !/^!quiethours Bot-testing\b/i.test(ex));
    }
    if (!caps.isAdmin) {
      item.usage = item.usage.replace(/!quiethours(?:\s+\[group\])?\s+\[range\|off\]/, caps.isDM ? '!quiethours [group]' : '!quiethours');
      item.options = item.options.map((opt) =>
        /^`!quiethours/.test(opt)
          ? (caps.isDM
            ? '`!quiethours [group]` — View current reminder quiet hours window for the group'
            : '`!quiethours` — View current reminder quiet hours window for the group')
          : opt
      );
      item.examples = item.examples.filter((ex) => !/\(Admin\)/i.test(ex));
    }
  } else if (topicKey === 'cancelpoll') {
    if (!caps.courtBookingEnabled) {
      item.description = item.description.replace(/,\s*releases any booked SCVCC courts,/g, '');
      item.options = item.options.map((opt) =>
        opt.replace(/,?\s*release(?:s|d)?(?:\s+any)?\s+booked\s+SCVCC\s+courts,?/gi, '')
          .replace(/\s{2,}/g, ' ')
      );
      item.examples = item.examples.map((ex) =>
        ex.replace(/,?\s*release(?:s|d)?\s+(?:booked\s+)?(?:SCVCC\s+)?courts,?/gi, '')
          .replace(/\s{2,}/g, ' ')
      );
    }
    if (!caps.isAdmin) {
      item.title = '🗑️ Cancel Poll (!cancelpoll)';
      item.description = caps.courtBookingEnabled
        ? 'Cancels the active match poll, releases any booked SCVCC courts, and deletes the message from WhatsApp.'
        : 'Cancels the active match poll and deletes the message from WhatsApp.';
      item.usage = '!cancelpoll [pollId]';
      item.options = stripOptionsMatching(item.options, [/^`!(?:cancelallpolls|clearallpolls)`/i]);
      item.aliases = ['!cancelpoll', '!deletepoll'];
      item.examples = item.examples.filter((ex) => !/^!(?:cancelallpolls|clearallpolls)\b/i.test(ex));
    }
  } else if (topicKey === 'pollstatus') {
    if (!caps.isAdmin) {
      item.usage = '!pollstatus [day/date-range | pollId/scheduleId | recurring] | !activepolls | !upcomingpolls';
      item.options = stripOptionsMatching(item.options, [/^`all`/i, /^`!cleanuppolls`/i]);
      item.aliases = item.aliases.filter((a) => !['!allpolls', '!cleanuppolls', '!allpollstatus', '!pollstatusall'].includes(a));
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
  } else if (topicKey === 'modifyinstance') {
    if (!caps.courtBookingEnabled) {
      item.usage = stripFlagTokens(item.usage, [
        /\/auto/g,
        /\[--courts-strategy=[^\]]+\]/g,
        /\[--booking-duration=[^\]]+\]/g,
        /\[--max-courts=[^\]]+\]/g,
        /\[--min-keep-courts=[^\]]+\]/g,
        /\[--skip-court=[^\]]+\]/g,
        /\[--unskip-court=[^\]]+\]/g,
        /\[--pre-allocate-slots\]/g,
        /\[--pre-book-courts=[^\]]+\]/g,
        /\[--booking-players=[^\]]+\]/g,
        /\[--booking-court-preference=[^\]]+\]/g,
        /\[--look-around=[^\]]+\]/g
      ]);
      item.options = stripOptionsMatching(item.options, isCourtOptionPattern).map((opt) => {
        if (/^`size`, `auto`/.test(opt)) {
          return '`size` or `opt-in [size]` — Update player spots (2, 4, 8, 12, 16), "opt-in", or "opt-in <N>" (capped Yes/No poll)';
        }
        return opt;
      });
      item.examples = item.examples.filter((ex) =>
        !/--skip-court|--unskip-court|\bauto\b|--max-courts|--min-keep-courts|--booking-court-preference|--courts-strategy|--look-around/i.test(ex)
      );
    }
  } else if (topicKey === 'recurringpoll') {
    if (caps.isDM && !caps.isAdmin) {
      item.usage = item.usage
        .split('\n')
        .filter((line) => !line.trim().startsWith('!recurringpoll ['))
        .join('\n');
      item.examples = item.examples.filter((ex) => !/^!recurringpoll\s+(?:\d|auto|opt-in|\d+(?::\d+)?(?:am|pm))/i.test(ex));
    }
    if (!caps.isAdmin) {
      item.usage = item.usage
        .replace(/\[id\/all\]/g, '[id]')
        .replace(/\s*\|\s*!clearallrecurringpolls/g, '');
      item.aliases = item.aliases.filter((a) => !ADMIN_ONLY_ALIASES.has(a.replace(/^!/, '').toLowerCase()));
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
    if (!caps.courtBookingEnabled) {
      item.description = 'Schedules and manages automated single-time or multi-time match polls that are posted to the group on specific days of the week or everyday. Schedules can be paused or resumed by the creator or group admins. Supports custom posting schedules (e.g. day before, hours before) and automatic pairings.';
      item.usage = stripFlagTokens(item.usage, [
        /\/auto/g,
        /\[--courts-strategy=[^\]]+\]/g,
        /\[--booking-duration=[^\]]+\]/g,
        /\[--max-courts=[^\]]+\]/g,
        /\[--min-keep-courts=[^\]]+\]/g,
        /\[--pre-allocate-slots\]/g,
        /\[--booking-strategy=[^\]]+\]/g,
        /\[--booking-schedule=[^\]]+\]/g,
        /\[--pre-book-courts=[^\]]+\]/g,
        /\[--booking-players=[^\]]+\]/g,
        /\[--booking-court-preference=[^\]]+\]/g,
        /\[--look-around=[^\]]+\]/g,
        /\s*\|\s*!recurringpoll advancedbookings \[id\]/g
      ]);
      item.options = stripOptionsMatching(item.options, isCourtOptionPattern).map((opt) => {
        if (/^`size`, `auto`/.test(opt)) {
          return '`size` or `opt-in [size]` — Number of player spots (2, 4, 8, 12, 16), or `opt-in [N]` for a Yes/No poll (optionally capped at N players, 1–40)';
        }
        if (/^`--pin`/.test(opt)) {
          return '`--pin` / `--no-pin` — Automatically pin each newly created poll instance in WhatsApp; automatically unpins when play completes (using group playDuration)';
        }
        return opt;
      });
      item.aliases = item.aliases.filter((a) => !['!advancedbookings', '!advancebookings'].includes(a));
      item.examples = item.examples.filter((ex) =>
        !/--booking-|--courts-strategy|--pre-book-courts|--pre-allocate-slots|--max-courts|--min-keep-courts|--look-around|look around|\bauto\b|advancedbookings|on SCVCC/i.test(ex)
      );
    }
  } else if (topicKey === 'weather') {
    if (!caps.isDM) {
      item.usage = stripGroupFlagFromText(item.usage);
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
    }
    if (!caps.isAdmin) {
      item.usage = item.usage.replace('[on|off|status]', '[status]');
      item.options = item.options.map((opt) =>
        /^`!weatheralerts/.test(opt)
          ? '`!weatheralerts [status]` — View proactive match-day adverse weather alerts status'
          : opt
      );
      item.examples = item.examples.filter((ex) => !/\(Admin only\)/i.test(ex));
    }
  } else if (topicKey === 'certcheck') {
    if (!caps.isAdmin) {
      item.description = 'Checks TennisRecord.com SSL certificate validation status.';
      item.usage = '!certstatus';
      item.options = item.options.slice(0, 1);
      item.aliases = ['!certstatus', '!certcheck', '!sslstatus'];
      item.examples = item.examples.slice(0, 1);
    }
  } else if (topicKey === 'reset') {
    if (!caps.isDM) {
      item.usage = '!reset';
      item.options = stripOptionsMatching(item.options, [/--group=/i]);
      item.examples = item.examples.filter((ex) => !/--group=/i.test(ex));
    }
  } else if (topicKey === 'help') {
    item.examples = item.examples.filter((ex) => {
      const m = ex.match(/^!help\s+([a-z0-9_-]+)/i);
      if (!m) return true;
      const targetTopic = COMMAND_ALIAS_MAP[m[1].toLowerCase()];
      return targetTopic ? isAliasAvailable(m[1].toLowerCase(), targetTopic, caps) : true;
    });
  }

  return item;
}

function formatCommandHelp(topicKey, caps = normalizeCapabilities(true)) {
  const item = buildCommandHelpData(topicKey, caps);
  if (!item) return null;

  const lines = [
    item.title,
    '─'.repeat(30),
    `📖 ${item.description}`,
    '',
    `⚙️ *Usage:*\n  ${item.usage}`
  ];

  if (Array.isArray(item.options) && item.options.length > 0) {
    lines.push('');
    lines.push('📋 *Options:*');
    for (const opt of item.options) {
      if (typeof opt === 'string') {
        lines.push(`  • ${opt}`);
      } else if (opt && typeof opt === 'object') {
        const flag = opt.name || opt.option || opt.flag || '';
        const desc = opt.description || opt.desc || '';
        const prefix = flag ? `\`${flag}\` — ` : '';
        lines.push(`  • ${prefix}${desc}`);
      }
    }
  }

  if (Array.isArray(item.aliases) && item.aliases.length > 0) {
    lines.push('', `🔀 *Aliases:* ${item.aliases.join(', ')}`);
  }
  if (Array.isArray(item.examples) && item.examples.length > 0) {
    lines.push('', '💡 *Examples:*', ...item.examples.map((ex) => `  • ${ex}`));
  }
  return lines.join('\n');
}

function helpText(specificCmd = null, optionsOrIsSuperAdmin = false) {
  if (typeof specificCmd === 'boolean') {
    optionsOrIsSuperAdmin = specificCmd;
    specificCmd = null;
  } else if (specificCmd && typeof specificCmd === 'object') {
    optionsOrIsSuperAdmin = specificCmd;
    specificCmd = null;
  }

  const caps = normalizeCapabilities(optionsOrIsSuperAdmin);

  if (specificCmd) {
    const cleanCmd = specificCmd.trim().replace(/^!/, '').toLowerCase();
    const topicKey = COMMAND_ALIAS_MAP[cleanCmd];
    if (!topicKey || !isAliasAvailable(cleanCmd, topicKey, caps)) {
      return `⚠️ Unknown command "!${cleanCmd}". Send "!help" to view all available commands.`;
    }
    const formatted = formatCommandHelp(topicKey, caps);
    if (formatted) {
      return formatted;
    }
    return `⚠️ Unknown command "!${cleanCmd}". Send "!help" to view all available commands.`;
  }

  const lines = [
    '📋 *Tennis Group Bot Commands:*'
  ];

  if (caps.courtBookingEnabled) {
    const modifyGroupNote = (caps.isDM && caps.isAdmin) ? ' [--group]' : '';
    const modifyAdminDesc = (caps.isDM && caps.isAdmin) ? ' (admins can specify group)' : '';
    lines.push(
      '',
      '🎾 *Courts & Club:*',
      '• `!courts [when] [time] [court] [pb]` – Check SCVCC court availability',
      '• `!courtbookings [when] [time] [court] [pb]` – View SCVCC court bookings & reservations',
      '• `!bookcourt [court] <time> [when] [players]` / `!bookcourt <pollId> [all|<count>] [Court <N>]` – Book a court directly or book additional courts for a poll'
    );
    if (caps.isGroup || caps.isAdmin) {
      lines.push(`• \`!modifycourt <id|court> to [court] [time] [when]${modifyGroupNote}\` – Modify an existing court reservation & update poll state${modifyAdminDesc}`);
    }
    lines.push(
      '• `!cancelcourt <id>` – Cancel SCVCC court reservation by ID',
      '• `!mybookings` – View your upcoming club court reservations'
    );
    if (caps.isAdmin) {
      const pauseTargetArg = caps.isSuperAdmin ? '[group|all]' : '[group]';
      const pauseRoleLabel = caps.isSuperAdmin ? '(Admin/Superadmin)' : '(Admin only)';
      lines.push(`• \`!pausecourtbookings ${pauseTargetArg}\` / \`!resumecourtbookings ${pauseTargetArg}\` – ${pauseRoleLabel} Pause or resume court bookings`);
    }
    lines.push('• `!webcam` / `!camera` – Send live SCVCC tennis court photo (or 10s video clip with `!webcam video`)');
  }

  lines.push('', '🗳️ *Match Polls & Scheduling:*');
  if (caps.isGroup || caps.isAdmin) {
    if (caps.courtBookingEnabled) {
      lines.push('• `!poll [size/auto/opt-in [size]] [when / time1, time2, ...] [at <postTime>] [--title="<title>"] [--courts-strategy=book|lookup|none] [--booking-duration] [--booking-court-preference] [--max-courts] [--single-vote] [--single-session] [--look-around]` – Create or schedule single-time or multi-time match poll (specify future poll creation time with `at <postTime>`)');
    } else {
      lines.push('• `!poll [size/opt-in [size]] [when / time1, time2, ...] [at <postTime>] [--title="<title>"] [--single-vote] [--single-session]` – Create or schedule single-time or multi-time match poll (specify future poll creation time with `at <postTime>`)');
    }
  }
  if (caps.courtBookingEnabled) {
    lines.push('• `!simulatepoll [size/auto/opt-in [size]] [when]` / `!simulaterecurring [id] [date]` – Generate throwaway test poll to preview slots & court availability');
  } else {
    lines.push('• `!simulatepoll [size/opt-in [size]] [when]` / `!simulaterecurring [id] [date]` – Generate throwaway test poll to preview slots');
  }
  lines.push(
    '• `!matchups [pollName/time] [--text]` (or `!draw`, `!rematch`) – Generate pairings, rotations & Ball Duty infographic (`--text` for plain text)',
    '• `!setlineup [poll/time] [--append] <lineup>` (or `!appendlineup`) – Manually set or append courts/sets for a poll lineup',
    '• `!publishlineup [poll/time] [--text]` (or `!postlineup`) – Publish or re-publish the Matchups & Ball Duty infographic for a saved/manual lineup',
    '• `!stoppoll` / `!resumepoll` – Stop or resume voting, reminders, and automatic court releases',
    '• `!remind` / `!forceremind` / `!pausereminders` / `!resumereminders` / `!quiethours` – Manage match reminders & quiet hours'
  );
  if (caps.isAdmin) {
    const cancelCourtsNote = caps.courtBookingEnabled ? ' (releases booked courts)' : '';
    lines.push(`• \`!cancelpoll\` / \`!cancelallpolls\` / \`!clearallpolls\` – Cancel poll(s)${cancelCourtsNote} or clear bot memory`);
  } else {
    const cancelCourtsNote = caps.courtBookingEnabled ? ' (releases booked courts)' : '';
    lines.push(`• \`!cancelpoll\` – Cancel poll${cancelCourtsNote} (creator or admin only)`);
  }
  lines.push('• `!setslots [id] [slotTime] <count/unlimited/reset>` – Internally limit poll or time-slot spots without modifying WhatsApp poll');
  if (caps.courtBookingEnabled) {
    lines.push('• `!releasecourt [id/time] <count/all> [--keep-size]` – Release booked courts for a poll, adjust size (unless `--keep-size`), and notify group');
    lines.push(
      caps.isAdmin
        ? '• `!pausecourtcancel [id/time/all]` / `!resumecourtcancel [id/time/all]` – Pause or resume automatic low-vote court cancellation on active polls'
        : '• `!pausecourtcancel [id/time]` / `!resumecourtcancel [id/time]` – Pause or resume automatic low-vote court cancellation on your polls'
    );
    lines.push(
      caps.isAdmin
        ? '• `!minkeepcourts [id/time/all] <N|off|default>` – Set minimum booked courts protected from automatic low-vote cancellation'
        : '• `!minkeepcourts [id/time] <N|off|default>` – Set minimum booked courts protected from automatic low-vote cancellation on your polls'
    );
  }
  if (caps.isAdmin) {
    lines.push('• `!pollstatus [day/date-range|all|id]` / `!activepolls` / `!upcomingpolls` – View poll status & voters (defaults to today)');
  } else {
    lines.push('• `!pollstatus [day/date-range|id]` / `!activepolls` / `!upcomingpolls` – View poll status & voters (defaults to today)');
  }

  lines.push('', '🔁 *Recurring Daily Polls:*');
  if (caps.isGroup || caps.isAdmin) {
    if (caps.courtBookingEnabled) {
      lines.push('• `!recurringpoll [size/auto/opt-in [size]] <matchTime / time1, time2, ...> [at <postTime>] [days] [--title="<title>"] [--booking-duration] [--court-preference] [--max-courts] [--single-vote] [--single-session] [--booking-strategy=advanced] [--look-around]` – Schedule recurring single-time or multi-time poll with poll creation time (`at <postTime>`)');
    } else {
      lines.push('• `!recurringpoll [size/opt-in [size]] <matchTime / time1, time2, ...> [at <postTime>] [days] [--title="<title>"] [--single-vote] [--single-session]` – Schedule recurring single-time or multi-time poll with poll creation time (`at <postTime>`)');
    }
  }
  lines.push(
    '• `!modifyrecurringpoll <id> [size/opt-in [size]] [matchTime] [at <postTime>] [days] [--title="<title>"]` – Modify recurring schedule template',
    '• `!modifyinstance <id> [size/opt-in [size]/reset] [when] [--title="<title>"]` – Modify an active poll instance or override future recurring instance slots',
    '• `!skipinstance [id] [count/day/date]` / `!unskipinstance [id] [count/day/date/all]` – Skip or restore instances of a recurring poll',
    caps.isAdmin
      ? '• `!pauserecurringpoll [id/all] [until <date>]` / `!resumerecurringpoll [id/all]` – Pause (with auto-resume date) or resume automated poll posting'
      : '• `!pauserecurringpoll [id] [until <date>]` / `!resumerecurringpoll [id]` – Pause (with auto-resume date) or resume automated poll posting',
    '• `!triggerrecurring [id] [day/date] [--force]` – Manually post a missed or upcoming recurring poll instance right now',
    '• `!recurringpolls` / `!recurringpoll status <id>` – List schedules or view schedule status'
  );
  if (caps.courtBookingEnabled) {
    lines.push('• `!recurringpoll advancedbookings [id]` (or `!advancedbookings [id]`) – (Admin/creator only) View upcoming advance court bookings tracked on recurring schedules');
  }
  if (caps.isAdmin) {
    lines.push('• `!cancelrecurringpoll <id>` / `!clearallrecurringpolls` – Cancel recurring schedules');
  } else {
    lines.push('• `!cancelrecurringpoll <id>` – Cancel recurring schedule (creator or admin only)');
  }

  lines.push(
    '',
    '🙋 *Availability & Matches:*',
    caps.isAdmin
      ? '• `!free <when>` / `!notfree` / `!clearfree` – Mark availability / view who is free'
      : '• `!free <when>` / `!notfree` – Mark availability / view who is free',
    '• `!score <side1> vs <side2> <score>` (multi-match via newline/`;`) – Record match result(s) & update ratings',
    '• `!leaderboard` (`--text` for plain text) – Leaderboard & Club Honors infographic (standings + superlatives)',
    '• `!ballduty [swap <player> [court]]` – View 30-day Ball Duty fairness ledger & swap court ball duty',
    '• `!stats [player]` – Generate personal player stats infographic card with avatar & badges',
    '• `!dailytrend [player]` – Generate current-month daily rating curve & sets won/lost bar trend chart',
    '• `!monthlytrend [player]` – Generate current-month calendar play heatmap & day-of-week win-rate breakdown',
    '• `!h2h <player>` / `!h2h <p1> vs <p2>` – Generate head-to-head rivalry infographic with avatars',
    '• `!odds <player>` / `!odds <s1> vs <s2>` – Check matchup win probabilities, streaks & H2H',
    '',
    '📊 *Ratings & Profile:*',
    '• `!ratings [player|tier|active] [--text]` – Adaptive NTRP ratings infographic & player scout card',
    '• `!setrating <rating>` – Update rating (2.5–4.5 scale)',
    caps.isAdmin
      ? (caps.tennisRecordEnabled
        ? '• `!resetrating [player]` – Reset rating to baseline The Tennis Desk / TennisRecord rating'
        : '• `!resetrating [player]` – Reset rating to group default rating')
      : (caps.tennisRecordEnabled
        ? '• `!resetrating` – Reset rating to baseline The Tennis Desk / TennisRecord rating'
        : '• `!resetrating` – Reset rating to group default rating'),
    caps.isAdmin
      ? (caps.tennisRecordEnabled
        ? '• `!unsetrating [player] [rating]` – Exclude player from external rating lookups (pauses updates)'
        : '• `!unsetrating [player] [rating]` – Mark player unrated / reset to group default or optional rating')
      : (caps.tennisRecordEnabled
        ? '• `!unsetrating [rating]` – Exclude yourself from external rating lookups (pauses updates)'
        : '• `!unsetrating [rating]` – Reset your rating to group default or optional rating'),
    caps.isAdmin
      ? '• `!ratingprovider [thetennisdesk|tennisrecord|none|default]` – View or change group rating provider'
      : '• `!ratingprovider` – View active group rating provider'
  );
  if (caps.isAdmin && caps.tennisRecordEnabled) {
    lines.push('• `!refreshratings` – (Admin only) Force refresh ratings from the group rating provider');
  }
  lines.push(
    caps.tennisRecordEnabled
      ? '• `!fullname <full name>` – Set real name & fetch baseline rating'
      : '• `!fullname <full name>` – Set your full name',
    '• `!alias [player]` / `!aliases` / `!setalias <alias>` / `!deletealias` – View & manage player aliases',
    '',
    '👥 *Player Activity & Participation:*',
    '• `!activity [player|active|cooling|atrisk|inactive|--all] [--text]` – Visual Multi-Channel Recency Timeline, Club Health Spotlight (25+ members), or 3-Swimlane Player Matrix (`--text` for plain text)',
    '• `!latestactivity [player] [--text]` – Show single latest activity time and type for player(s)',
    '• `!inactiveplayers [period] [--text]` / `!checkinactivity` – List inactive players or evaluate inactivity milestones',
    '',
    '🌤️ *Utility & Maintenance:*',
    caps.isAdmin
      ? '• `!weather [best|weekend|day] [time/range] [location]` / `!weatheralerts [on|off|status]` – Hourly tennis weather infographic, best play windows finder, & proactive match alerts'
      : '• `!weather [best|weekend|day] [time/range] [location]` / `!weatheralerts [status]` – Hourly tennis weather infographic, best play windows finder, & proactive match alerts',
    '• `!ping` – Check bot connectivity'
  );

  if (caps.isSuperAdmin && caps.isDM) {
    lines.push(
      '• `!groups` – (Superadmin only via DM) List names and JIDs of all WhatsApp groups the bot is in',
      '• `!groupconfig` / `!setgroupconfig` / `!addgroup` / `!removegroup` – (Superadmin only via DM) Manage groups & configuration (sport, bookingStrategy, bookingSchedule, playDuration, courtConfig, minCourtsToKeep, leaderboardScoring, leaderboardMinSets, maxLlmCallsPerDay, player accounts, notifications, multiVote, multiSessionMode); also `!courtconfig` / `!setcourtconfig`'
    );
  }
  if (caps.isSuperAdmin && caps.courtBookingEnabled) {
    lines.push('• `!pauseallcourtbookings` / `!resumeallcourtbookings` – (Superadmin only) Single command to pause or resume court bookings across all groups');
  }

  if (caps.isAdmin) {
    lines.push(
      '• `!syncmembers` / `!syncgroup` – (Admin only) Synchronize names, ratings, and activity stores with group membership',
      '• `!maplid <name> = <phone>` (or `!setlid`, `!mapphone`) – (Admin only) Resolve phone number to WhatsApp LID and save name in names.json',
      '• `!resolvename <name>` (or `!checkname`, `!lookupname`) – (Admin only) Check which player a name/alias resolves to',
      '• `!reset` – (Admin only) Clear conversation memory & recent logs'
    );
  }
  if (caps.tennisRecordEnabled) {
    lines.push(
      caps.isAdmin
        ? '• `!certstatus` / `!suspendcert` / `!resumecert` – (Admin only) Manage SSL cert verification'
        : '• `!certstatus` – Check TennisRecord SSL cert verification status'
    );
  }

  const tipCandidates = [];
  if (caps.courtBookingEnabled) {
    tipCandidates.push('`!help courts`', '`!help bookcourt`');
    if (caps.isGroup || caps.isAdmin) tipCandidates.push('`!help modifycourt`');
  }
  if (caps.isGroup || caps.isAdmin) tipCandidates.push('`!help poll`');
  tipCandidates.push('`!help recurringpoll`', '`!help score`');

  lines.push(
    '',
    `💡 *Tip:* Send \`!help <command>\` (e.g. ${tipCandidates.join(', ')}) for detailed usage and examples.`
  );

  return lines.join('\n');
}

module.exports = {
  helpText,
  normalizeCapabilities,
  isTopicAvailable,
  isAliasAvailable,
  COMMAND_HELP,
  COMMAND_ALIAS_MAP,
  SUPERADMIN_TOPIC_KEYS
};
