/**
 * Claude Tool Definitions & Schemas for Tenbot
 */

const CLAUDE_TOOLS = [
  {
    name: 'simulate_poll',
    description: 'Simulates generating a mock throwaway tennis match poll that is not tracked, recorded, or saved anywhere, allowing you to preview how the poll and court availability will look for a given day or future date. For recurring polls, you can specify scheduleId and a future date to check how many slots and courts would be in the poll on that future date.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'Optional recurring poll schedule ID (e.g. "rec_1") to simulate a recurring poll instance for a future date.'
        },
        targetDayOrDate: {
          type: 'string',
          description: 'Optional future date or day of week to simulate the poll for (e.g. "Friday", "next Monday", "2026-11-06", "tomorrow"). If omitted for a recurring poll, defaults to the next scheduled match date.'
        },
        title: {
          type: 'string',
          description: 'Optional custom title for the simulated poll (e.g. "Friday Night Lights", "Weekend Doubles").'
        },
        size: {
          description: 'Total number of players for the match (2 for singles, 4/8/12/16 for doubles, or 1–40 as max player cap when type is "opt_in"), or "auto" to automatically calculate spots based on SCVCC court availability.'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Poll format: "spots" for numbered player slots or "opt_in" for Yes/No opt-in poll (with optional size cap).'
        },
        court: {
          type: 'string',
          description: 'Optional specific court for the match (e.g. "Court 2").'
        },
        when: {
          type: 'string',
          description: 'Human-readable day/time description (e.g. "9am", "6pm", "Tomorrow 9am", "Saturday 9am", "2026-11-06 7pm").'
        },
        dayWord: {
          type: 'string',
          description: 'Day word or date mentioned in the request (e.g. "today", "tomorrow", "Saturday", "2026-11-06").'
        },
        timeWord: {
          type: 'string',
          description: 'Time word mentioned in the request (e.g. "9am", "6:30pm", "7pm").'
        },
        courtsStrategy: {
          type: 'string',
          enum: ['book', 'lookup', 'none'],
          description: 'Court handling strategy: "book" (pre-books courts and checks availability), "lookup" (checks availability without pre-booking; default for simulation), or "none" (no court handling).'
        },
        maxCourts: {
          type: 'integer',
          description: 'Maximum courts to use for auto-sized polls.'
        },
        lookAround: {
          type: 'string',
          description: 'Optional look-around search window for court availability (e.g. "30m", "1h").'
        },
        bookingDuration: {
          description: "Court booking duration in minutes: 30, 60, 90 (default), or 120. Also accepts e.g. '60min', '1h', '1.5h', '2h', or 'default'."
        },
        maxOptionsPerPoll: {
          description: "Optional maximum number of options per poll (cannot exceed WhatsApp's limit of 12). Must be a valid player count configuration: 2, 4, 8, or 12 (default: 12, or 'default'). When player spots exceed this limit, the poll splits across multiple sub-polls."
        },
        minCourtsToKeep: {
          description: "Minimum number of booked courts to keep from automatic low-vote court cancellation (0–20, 'off'/'none' for 0, or 'default'/null to reset to group default)."
        },
        timeSlots: {
          description: "Optional list of multiple play time slots for a multi-time poll (e.g. [\"8am(4)\", \"8:30am+(4)\", \"9:30am(8)\", \"7pm+\"] or [{ time: \"8:30am+\", size: 4 }, { time: \"7pm\", orLater: true }]). A trailing \"+\" on a time denotes that time or later (e.g. \"8:30am+\", \"7pm+\"). Can also be specified directly in when/matchTime as comma-separated times (e.g. \"Saturday 8:30am+, 7pm+\")."
        },
        multiVote: {
          type: "boolean",
          description: "For multi-time polls: whether players can vote for multiple time slots (true, default) or only a single time slot (false)."
        },
        multiSessionMode: {
          type: "string",
          enum: ["independent", "single_session"],
          description: "For multi-time polls: 'independent' (default, players are counted in every time slot they vote for) or 'single_session' (once a player is placed into a filled/resolved session, they are excluded from later sessions in the same poll). If single-vote mode is set, single_session is automatically implied."
        }
        ,
        pin: {
          type: 'boolean',
          description: 'Whether to pin the created poll message in the WhatsApp chat (or preview pinning in simulation). Unpins automatically when play completes unless unpinAtClosingTime is true.'
        },
        pinDuration: {
          type: 'string',
          description: 'Optional WhatsApp pin duration ("24h", "7d", or "30d"). Defaults to 7d (or 30d if play time is >7 days away).'
        },
        unpinAtClosingTime: {
          type: 'boolean',
          description: 'Optional: set to true to keep the poll pinned until court closing time (default 10:00 PM PT) instead of unpinning when play completes (default: false).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or WhatsApp JID when simulating from a DM.'
        }
      }
    }
  },
  {
    name: 'create_poll',
    description: 'Creates and sends a WhatsApp poll for organizing a tennis match in the group. Always call this tool directly when asked to create a poll without asking for user confirmation beforehand, even if the creator already has other polls (especially when the start time is 90 minutes or more away or rolled over to the next day). If type is "spots" (default when size is given), creates numbered slot spots; if the given player count does not match a valid count (2 for singles, 4/8/12 for doubles), it assumes creator and virtual players and starts labels from Player <valid count - given count + 1>. If type is "opt_in" or size is omitted, creates a single two-option ("Yes" / "No") opt-in poll where players vote Yes to opt in — optionally capped at "size" (1–40) maximum players. Note: users are in San Jose, CA (Pacific Time). If both day and time are given and in the past, poll creation is rejected. If only a start time is specified and the current time is greater than the start time, the poll is automatically created for the next day with that start time. If modifying/replacing an existing poll, set cancelExisting to true to delete the older poll from WhatsApp. Note: court handling is governed by courtsStrategy ("book", "lookup", or "none"; default: "none"). When courtsStrategy is "lookup" or "book", SCVCC court availability is checked; if no courts are available at that time, the poll is not created and a notification is sent instead. When courtsStrategy is "book", courts are also pre-booked in advance.',
    input_schema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional custom title for the poll (e.g. "Friday Night Lights", "Sunday Doubles").'
        },
        size: {
          description: 'Total number of players for the match (2 for singles, 4/8/12/16 for doubles, or 1–40 as max player cap when type is "opt_in"), or "auto" to automatically calculate spots (4, 8, or 12) based on SCVCC pre-booked and free courts. Words for numbers (e.g. "four", "two", "eight") map to their numeric values (4, 2, 8). Do not confuse court numbers (e.g. "court 2") with size. If omitted with type "opt_in" (or no type), an uncapped Yes/No opt-in poll is created.'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Poll format: "spots" for numbered player slots or "opt_in" for a Yes/No poll (with optional size cap).'
        },
        court: {
          type: 'string',
          description: 'Optional specific court for the match (e.g. "Court 2", "Court 3", "Pickleball 1").'
        },
        when: {
          type: 'string',
          description: 'Human-readable day/time description (e.g. "9am", "6pm", "Tomorrow 9am", "Saturday 9am", "Tonight 6pm"). If user only specified a time, pass just that time (e.g. "9am").'
        },
        dayWord: {
          type: 'string',
          description: 'Day word explicitly mentioned by the user (e.g. "today", "tomorrow", "Saturday", "Sun"). If user only gave a time, omit this field or leave null.'
        },
        timeWord: {
          type: 'string',
          description: 'Time word mentioned in the request (e.g. "9am", "6:30pm", "7pm").'
        },
        includeCreator: {
          type: 'boolean',
          description: 'Whether the user requesting the fixed-spot poll is playing in it. Set to false ONLY if the user explicitly stated they are not playing (e.g. "I\'m not playing"). Do NOT set to false for time conflicts; the backend automatically checks conflicts on the resolved play date/time.'
        },
        cancelExisting: {
          type: 'boolean',
          description: 'Set to true if user requested changes to the current poll or is replacing an existing active poll. Deletes the older poll from WhatsApp.'
        },
        replacePollId: {
          type: 'string',
          description: 'Optional poll ID of an older/existing poll to cancel and delete from WhatsApp when creating this new poll.'
        },
        lineupGeneration: {
          type: 'string',
          enum: ['filled', 'fallback', 'manual', 'none'],
          description: "Lineup generation mode: 'filled' (generate lineups when poll is filled), 'fallback' (auto-generate at lineupLeadTime if filled and no manual lineups posted; if manual lineup posted, post it as infographic at lineupLeadTime), 'manual' (read manual lineups posted in chat and post as infographic at lineupLeadTime), or 'none' (disabled — no lineup parsing or generation)."
        },
        lineupLeadTime: {
          type: 'string',
          description: "Configurable amount of time before play time to generate fallback lineups or post manual lineup infographic/reminders (e.g. '30m', '1h', '2 hours'). Defaults to 30 mins."
        },
        reminders: {
          type: 'boolean',
          description: "Whether automated match reminder notifications are enabled for this poll (default: true for single-time polls, false for multi-time polls)."
        },
        slotCheck: {
          type: 'boolean',
          description: "Whether to warn if players vote on the same slot (true for separate slots like Player 1, Player 2; false for shared options like Yes/No)."
        },
        courtsStrategy: {
          type: 'string',
          enum: ['book', 'lookup', 'none'],
          description: 'Court handling strategy for the poll: "book" (pre-books courts before play time and checks court availability), "lookup" (checks court availability during poll creation without pre-booking), or "none" (no court handling; default).'
        },
        '--pre-allocate-slots': {
          type: 'boolean',
          description: "Whether to include named voting slots for booking players on prebooked courts (e.g. \"Conrad's Spot\"). Defaults to false (standard numbered slots like Player 1, Player 2 are used)."
        },
        'pre-allocate-slots': {
          type: 'boolean',
          description: "Whether to include named voting slots for booking players on prebooked courts (e.g. \"Conrad's Spot\"). Defaults to false (standard numbered slots like Player 1, Player 2 are used)."
        },
        preAllocateSlots: {
          type: 'boolean',
          description: "Whether to include named voting slots for booking players on prebooked courts. Defaults to false."
        },
        'prebooked-spots': {
          type: 'boolean',
          description: "Legacy alias for pre-allocate-slots."
        },
        includePrebookedSpots: {
          type: 'boolean',
          description: "Legacy alias for pre-allocate-slots."
        },

        preBookCourts: {
          type: 'integer',
          description: "Optional number of courts to pre-book when poll size is 'auto'. If not specified, uses group setting or defaults to 1."
        },
        bookingPlayers: {
          description: 'Optional player names to use for court pre-booking. Can be a single list of names (e.g. ["P1", "P2"]) or multiple lists for booking more than one court (e.g. [["P1", "P2"], ["P3", "P4"]]). If omitted, the default list from group configuration is used.'
        },
        lookAround: {
          type: 'string',
          description: 'Optional look around period/window around poll start time (e.g. "1 hour", "1h", "30m", "60 mins") to search for prebooked courts and retry court booking across subsequent 30-min start times if needed.'
        },
        maxCourts: {
          type: 'integer',
          description: "Optional maximum number of courts to use for the poll when size is 'auto' (including booked, tentative, and available courts). The number of voting slots will be 4 times the number of courts."
        },
        bookingDuration: {
          description: "Court booking duration in minutes: 30, 60, 90 (default), or 120. Also accepts e.g. '60min', '1h', '1.5h', '2h', or 'default'."
        },
        maxOptionsPerPoll: {
          description: "Optional maximum number of options per poll (cannot exceed WhatsApp's limit of 12). Must be a valid player count configuration: 2, 4, 8, or 12 (default: 12, or 'default'). When player spots exceed this limit, the poll splits across multiple sub-polls."
        },
        minCourtsToKeep: {
          description: "Minimum number of booked courts to keep from automatic low-vote court cancellation (0–20, 'off'/'none' for 0 to override group default, or 'default'/null to inherit group default)."
        },
        timeSlots: {
          description: "Optional list of multiple play time slots for a multi-time poll (e.g. [\"8am(4)\", \"8:30am+(4)\", \"9:30am(8)\", \"7pm+\"] or [{ time: \"8:30am+\", size: 4 }, { time: \"7pm\", orLater: true }]). A trailing \"+\" on a time denotes that time or later (e.g. \"8:30am+\", \"7pm+\"). Can also be specified directly in when/matchTime as comma-separated times (e.g. \"Saturday 8:30am+, 7pm+\")."
        },
        multiVote: {
          type: "boolean",
          description: "For multi-time polls: whether players can vote for multiple time slots (true, default) or only a single time slot (false)."
        },
        multiSessionMode: {
          type: "string",
          enum: ["independent", "single_session"],
          description: "For multi-time polls: 'independent' (default, players are counted in every time slot they vote for) or 'single_session' (once a player is placed into a filled/resolved session, they are excluded from later sessions in the same poll). If single-vote mode is set, single_session is automatically implied."
        }
        ,
        pin: {
          type: 'boolean',
          description: 'Whether to automatically pin the created poll message in the WhatsApp chat. Unpins automatically when play completes unless unpinAtClosingTime is true.'
        },
        pinDuration: {
          type: 'string',
          description: 'Optional WhatsApp pin duration ("24h", "7d", or "30d"). Defaults to 7d (or 30d if play time is >7 days away).'
        },
        unpinAtClosingTime: {
          type: 'boolean',
          description: 'Optional: set to true to keep the poll pinned until court closing time (default 10:00 PM PT) instead of unpinning when play completes (default: false).'
        }
      }
    }
  },
  {
    name: 'unset_rating',
    description: 'Marks a player (or the sender if player is omitted) as not having a rating record in TennisRecord.com. Sets tennisRecord to false (pausing automatic updates and preventing superadmin alerts), clears any profile URL, and sets their rating to the provided rating or the group defaultRating (3.0 by default). Non-admins can only unset their own rating; only group admins can unset ratings for other players.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name or alias to mark as unrated. If omitted, applies to the sender.'
        },
        rating: {
          type: 'number',
          description: 'Optional rating value to assign (between 2.5 and 4.5, e.g. 3.0, 3.5). If omitted, uses the group defaultRating (3.0 by default).'
        }
      }
    }
  },
  {
    name: 'reset_rating',
    description: 'Resets a player\'s rating (or the sender\'s rating if player is omitted) back to their baseline TennisRecord rating (or the group defaultRating, 3.0 by default). Non-admins can only reset their own rating; only group admins can reset ratings for other players.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name or alias to reset rating for. If omitted, resets the sender\'s rating.'
        }
      }
    }
  },
  {
    name: 'generate_matchups',
    description: 'Generates and posts singles/doubles matchups and rotations from current poll votes. Always call this tool when the user asks to generate matchups, draw, or make teams for a poll (whether active, filled, or resolved/rematch). If the user asks to keep specific players on the same team or partner together (e.g. "keeping PlayerA and PlayerB in same team", "partner P1 with P2", "with X and Y together"), pass them in fixedPairs as a 2D array of player name pairs (e.g. [["PlayerA", "PlayerB"]]). For manual match polls, uses poll labels and adds creator / extra players (<creatorName>, <creatorName> 2, etc.) until a valid player count configuration is reached.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to generate matchups for if user specified or if multiple polls exist.'
        },
        pollName: {
          type: 'string',
          description: 'Optional poll name or time keyword (e.g. "8am", "10am", "Tennis 8am") to match the specific poll.'
        },
        fixedPairs: {
          type: 'array',
          items: {
            type: 'array',
            items: { type: 'string' }
          },
          description: '2D array of player name pairs who MUST be partners on the same team across sets (e.g. [["PlayerA", "PlayerB"]]). Pass this whenever the user asks to keep players on the same team, partner them together, or pair them.'
        },
        prebookedCourts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of prebooked courts (e.g. ["Court 2", "Court 3"]) to assign matches to first before unbooked matches (M1, M2).'
        },
        text: {
          type: 'boolean',
          description: 'If true, sends plain text matchups instead of the visual Matchups & Ball Duty infographic card.'
        }
      }
    }
  },
  {
    name: "parse_lineup",
    description: "Parses, extracts, and records (or appends to) a tennis match lineup, court assignments, teams, or rotations from message text or structured input. Attributes the lineup to the matching active or resolved match poll in the chat (or target group when called from a DM with `group`), records the draw in pair history, and updates player activity. Set `append: true` when adding courts or sets to an existing poll lineup instead of overwriting it. If the number of players listed in a match lineup is 1 less than a valid player configuration (e.g. 1 player for singles, 3 players for 1 doubles court, 7 players for 2 courts, 11 players for 3 courts), include the message sender or poll creator as the missing player to complete the underfilled court. Lineup messages posted in chat take preference over poll votes or automated poll lineups. Always call this tool when a user shares, posts, updates, appends to, or asks to set/record match lineups, court assignments, or matchups (e.g. \"Court 1: Alice & Bob vs Charlie & Dave\", \"Set 1: Court 2 Mike / Sara vs John / Alex\", \"@P1 @P2 @P3 @P4 - Court 6 7pm\").",
    input_schema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "The raw message text containing the lineup, court assignments, or matchups."
        },
        group: {
          type: "string",
          description: "Optional WhatsApp group name, alias, or JID (for DMs targeting a specific group)."
        },
        pollId: {
          type: "string",
          description: "Optional specific poll ID to attribute the lineup to."
        },
        pollName: {
          type: "string",
          description: "Optional poll name or time keyword (e.g. \"9am\", \"6pm\") to match the specific poll."
        },
        append: {
          type: "boolean",
          description: "If true, merges/appends these courts or sets onto the poll's existing lineup instead of replacing it."
        },
        lineup: {
          type: "object",
          description: "Optional pre-parsed structured lineup object with type (\"singles\"|\"doubles\"), optional time, players array, and sets array with courts and teamA/teamB.",
          properties: {
            type: {
              type: "string",
              enum: ["singles", "doubles"],
              description: "Format of the match: singles or doubles."
            },
            time: {
              type: "string",
              description: "Optional match time (e.g. \"9:00am\", \"7pm\")."
            },
            players: {
              type: "array",
              items: { type: "string" },
              description: "List of all player names participating in the lineup."
            },
            sets: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  set: { type: "integer" },
                  courts: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        court: { type: "integer" },
                        teamA: { type: "array", items: { type: "string" } },
                        teamB: { type: "array", items: { type: "string" } }
                      },
                      required: ["court", "teamA", "teamB"]
                    }
                  }
                },
                required: ["set", "courts"]
              }
            }
          }
        }
      }
    }
  },

  {
    name: 'add_alias',
    description: 'Adds an alias or nickname for a player so the bot recognizes them by either their full name or any of their aliases.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'The player full display name or existing alias.'
        },
        alias: {
          type: 'string',
          description: 'The new alias or nickname to associate with this player.'
        },
        global: {
          type: 'boolean',
          description: 'If true, saves the alias globally across all groups instead of only the current/target group.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when running from DM or targeting a specific group.'
        }
      },
      required: ['player', 'alias']
    }
  },
  {
    name: 'remove_alias',
    description: 'Removes an alias or nickname from a player.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name if known.'
        },
        alias: {
          type: 'string',
          description: 'The alias or nickname to remove.'
        },
        global: {
          type: 'boolean',
          description: 'If true, removes the alias from the global aliases list instead of only the current/target group.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when running from DM or targeting a specific group.'
        }
      },
      required: ['alias']
    }
  },
  {
    name: 'get_aliases',
    description: 'Lists recorded player names and their aliases, or looks up which player an alias belongs to and what aliases a player currently has.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player display name or full name to check aliases for. If omitted along with alias, returns the full list of players and aliases.'
        },
        alias: {
          type: 'string',
          description: 'Optional alias to look up (to check who it belongs to or verify whether it still exists).'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when running from DM or targeting a specific group.'
        }
      }
    }
  },
  {
    name: 'set_full_name',
    description: 'Sets or updates the full name for a player (or for the sender if player is omitted) and initializes/refreshes their rating from TennisRecord.com using the full name.',
    input_schema: {
      type: 'object',
      properties: {
        fullName: {
          type: 'string',
          description: 'The complete full name of the player (e.g. "Pramod Immaneni", "John Smith").'
        },
        player: {
          type: 'string',
          description: 'Optional display name or alias of the player to update. If omitted, updates the sender.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when running from DM or targeting a specific group.'
        }
      },
      required: ['fullName']
    }
  },

  {
    name: 'get_ratings',
    description: 'Gets player ratings (2.50-4.50 scale; a pairing rating is the sum of its two players) for the current group or for a specific player (resolving names and aliases). Call this whenever asked about player ratings, comparing players/teams, or predicting/evaluating matchups.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name or alias to look up a single player\'s rating. If omitted, returns ratings for all rated players in the group.'
        },
        tier: {
          type: 'string',
          description: 'Optional NTRP tier filter (e.g. "4.0+", "3.5", "3.0", "<3.0").'
        },
        active: {
          type: 'boolean',
          description: 'If true, filter to currently active players only.'
        },
        text: {
          type: 'boolean',
          description: 'If true, skip generating an infographic image and return text only.'
        }
      }
    }
  },
  {
    name: 'set_rating',
    description: 'Sets or updates the rating for the user who sent the message (or for a named player if specified). Rating must be a number between 2.5 and 4.5. Non-admins can only change their own rating; only group admins can change ratings for other players.',
    input_schema: {
      type: 'object',
      properties: {
        rating: {
          type: 'number',
          description: 'The rating value to set (between 2.5 and 4.5, e.g. 3.0, 3.5, 4.0, 4.25).'
        },
        player: {
          type: 'string',
          description: 'Optional player name. If omitted, updates the sender\'s rating.'
        }
      },
      required: ['rating']
    }
  },
  {
    name: 'get_scores',
    description: 'Retrieves recorded match scores for the group (kept per the group\'s scoresRetentionMonths setting, defaulting to 1 calendar month until that month\'s leaderboard resets). Supports filtering by date or period (e.g. "today", "yesterday", "last 7 days", "this month", "11/10 to 11/15", "monday", "all"), by player name or alias, or by result count. Each match includes its #number and ID (e.g. m_...) needed for editing or deleting.',
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional date, period, limit, or player query (e.g. "today", "yesterday", "last 7 days", "this month", "11/10 to 11/15", "10", "all", or a player name).'
        },
        player: {
          type: 'string',
          description: 'Optional player name or alias (or "me") to filter matches involving that player.'
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of matches to return (1-50).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'report_score',
    description: 'Records one or more completed tennis match scores (singles or doubles), updates player ratings and the monthly leaderboard, and returns rating updates. Provide either structured fields (side1, side2, score) or raw match text ("Mike & Sara vs John & Alex 6-4 7-5", or multiple matches separated by newlines, ";", or ".").',
    input_schema: {
      type: 'object',
      properties: {
        side1: {
          description: 'First side (team/player): array of player names (e.g. ["Mike", "Sara"]) or string (e.g. "Mike & Sara"). For "def"/"beat" results, put the winners here.'
        },
        side2: {
          description: 'Second side (team/player): array of player names (e.g. ["John", "Alex"]) or string (e.g. "John & Alex").'
        },
        score: {
          type: 'string',
          description: 'Set scores matching side1 vs side2 order (e.g. "6-4 7-5", "6-4, 4-6, 10-8", "(6-4 7-5)", "7-6(4) 6-4").'
        },
        text: {
          type: 'string',
          description: 'Alternative raw score report text for one or more matches (e.g. "Mike & Sara vs John & Alex 6-4 7-5", or multiple matches separated by newlines, ";", or ".").'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'edit_score',
    description: 'Edits an existing recorded match score by match number (e.g. "#1") or match ID (e.g. "m_..."), recalculating player ratings and the leaderboard. Only group admins or players involved in the match can edit it.',
    input_schema: {
      type: 'object',
      properties: {
        scoreId: {
          type: 'string',
          description: 'Match number (e.g. "#1", "1") or match ID (e.g. "m_1700000000_ab12") to edit. Call get_scores first if you need the number or ID.'
        },
        score: {
          type: 'string',
          description: 'The new set scores (e.g. "6-3 6-4", "(6-4, 7-5)") or full updated result (e.g. "Mike & Sara vs John & Alex 6-4 7-5").'
        },
        side1: {
          description: 'Optional updated first side (player name(s) or array) if the players/teams also changed.'
        },
        side2: {
          description: 'Optional updated second side (player name(s) or array) if the players/teams also changed.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      },
      required: ['scoreId', 'score']
    }
  },
  {
    name: 'delete_score',
    description: 'Deletes a recorded match score by match number (e.g. "#1") or match ID (e.g. "m_..."), reverting its player rating adjustments and removing it from the leaderboard. Only group admins or players involved in the match can delete it.',
    input_schema: {
      type: 'object',
      properties: {
        scoreId: {
          type: 'string',
          description: 'Match number (e.g. "#1", "1") or match ID (e.g. "m_1700000000_ab12") to delete. Call get_scores first if you need the number or ID.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      },
      required: ['scoreId']
    }
  },
  {
    name: 'get_leaderboard',
    description: 'Generates and sends the Leaderboard & Club Honors infographic PNG card (Top 3 podium with avatars, ranked standings table, plus club superlatives like Streak Master, Giant Killer, Ice in Veins, The Baker, Dynamic Duo, Stock Rising, and Court Ironman). Supports plain text output when text is true.',
    input_schema: {
      type: 'object',
      properties: {
        allTime: {
          type: 'boolean',
          description: 'Set to true for standings across all retained scores across all groups; false or omitted for current calendar month standings in the group.'
        },
        text: {
          type: 'boolean',
          description: 'Set to true to return plain text standings and superlatives without sending an image card.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_head_to_head',
    description: 'Computes the head-to-head rivalry record between two players (including singles, doubles matchups, and record when playing as partners) or two doubles teams, and sends a visual infographic PNG card with player avatars to the chat. If only one opponent is specified (e.g. "how am I doing against Bob" or "h2h Rajah"), omit player1 (or pass just player2/text) and the message sender will automatically be compared as the first player.',
    input_schema: {
      type: 'object',
      properties: {
        player1: {
          type: 'string',
          description: 'Optional first player (or doubles team like "Alice & Bob"). If omitted when player2 is provided, defaults to the message sender.'
        },
        player2: {
          type: 'string',
          description: 'Second player (or doubles team like "Carol & Dave") to compare against player1 (or against the sender if player1 is omitted).'
        },
        text: {
          type: 'string',
          description: 'Optional freeform head-to-head query string, e.g. "Alice vs Bob", "Bob" (uses sender vs Bob), or "A/B vs C/D".'
        },
        allTime: {
          type: 'boolean',
          description: 'Set to true to aggregate retained scores across all groups instead of just the current group.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_player_stats',
    description: 'Generates and sends a visual player stats infographic PNG card (WhatsApp avatar, NTRP rating & delta, leaderboard rank, match/set/game record, recent form, tiebreaks, bagels/breadsticks, best partner, toughest nemesis, earned badges, and recent matches). Omit player to show stats for the message sender.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name, alias, or @mention. Omit (or pass "me") to view stats for the message sender.'
        },
        allTime: {
          type: 'boolean',
          description: 'Set to true for all retained scores across all groups; false or omitted for current calendar month stats in the group.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_daily_trend',
    description: 'Generates and sends a current-month daily breakdown PNG infographic for a player (day-by-day NTRP rating progression line chart for the current calendar month, diverging daily sets won/lost bar chart with game differentials and weekend shading, plus 4 KPI summary tiles: active play days, best day, weekday vs weekend split, and month-to-date totals). Omit player to show the daily trend for the message sender.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name, alias, or @mention. Omit (or pass "me") to view the daily trend for the message sender.'
        },
        allTime: {
          type: 'boolean',
          description: 'Set to true to aggregate retained scores across all groups instead of just the current group (still scoped to the current calendar month).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_monthly_trend',
    description: 'Generates and sends a current-month calendar heatmap PNG infographic for a player (current calendar month Sun–Sat rows showing daily sets W-L and game differential, a month-to-date NTRP rating curve sparkline, and a Sun–Sat day-of-week set win-rate bar breakdown). Omit player to show the monthly trend for the message sender.',
    input_schema: {
      type: 'object',
      properties: {
        player: {
          type: 'string',
          description: 'Optional player name, alias, or @mention. Omit (or pass "me") to view the monthly trend for the message sender.'
        },
        allTime: {
          type: 'boolean',
          description: 'Set to true to aggregate retained scores across all groups instead of just the current group (still scoped to the current calendar month).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_matchup_odds',
    description: 'Calculates expected win probability odds (using group Elo ratings) between two players or doubles teams, along with Coin-flip / Edge / Upset Watch outlook, active win/loss streaks, and head-to-head context.',
    input_schema: {
      type: 'object',
      properties: {
        side1: {
          type: 'string',
          description: 'Optional first side (player or doubles pair like "Alice & Bob"). If omitted when side2/player is provided, defaults to the message sender.'
        },
        side2: {
          type: 'string',
          description: 'Second side (player or doubles pair like "Carol & Dave") to compare against side1 (or against the sender).'
        },
        text: {
          type: 'string',
          description: 'Optional freeform matchup odds query (e.g. "Alice vs Bob", "Bob", or "Alice/Bob vs Carol/Dave").'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_availability',
    description: 'Fetches who has marked themselves free / available to play tennis (via !free) in this group.',
    input_schema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_weather',
    description: 'Get outdoor tennis weather forecast (°F, mph, wind direction, court dry-time, dew risk, UV, AQI, lights) and send an hourly weather or best-play-windows infographic highlighting active poll play time(s).',
    input_schema: {
      type: 'object',
      properties: {
        location: {
          type: 'string',
          description: 'Location, city name, configured court name (e.g. "SCVCC"), or lat/long coordinates (e.g. "37.2654, -122.0230"). Defaults to the group\'s configured court location, or San Jose, CA if omitted.'
        },
        day: {
          type: 'string',
          description: 'Optional target day or date (e.g. "today", "tomorrow", "Tuesday", "12/05", "weekend"). Defaults to today (highlighting remaining play windows today, or current time through 10pm if none remain).'
        },
        time_range: {
          type: 'string',
          description: 'Optional play time or time range (e.g. "6pm-8pm", "8:30am to 10:30am", "7pm"). Overrides poll window highlight for that query.'
        },
        mode: {
          type: 'string',
          enum: ['forecast', 'best'],
          description: 'Use "forecast" (default) for hourly weather timeline, or "best" to find and rank the best 2-hour outdoor tennis play windows.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_poll_status',
    description: 'Fetches current status, poll IDs, vote counts, currently playing/in lists, manual poll rosters, courts, reminders, and lineups for match polls in this chat. Use this whenever asked about active, upcoming, or tracked polls, who voted, who is playing, how many spots are left, or before modifying/cancelling/generating matchups for a poll.',
    input_schema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          enum: ['active', 'upcoming', 'all', 'recurring'],
          description: 'Filter polls: "all" (default, includes active/filled/stopped/resolved/expired polls in this chat plus recurring schedule summaries), "active" (active, filled, or stopped polls only), "upcoming" (polls whose play time has not passed), or "recurring" (poll instances created from recurring schedules).'
        },
        targetId: {
          type: 'string',
          description: 'Optional poll ID, recurring schedule ID (e.g. "rec_1"), poll time, title, or creator name (e.g. "9am", "manual") to look up a specific poll.'
        },
        dateRange: {
          type: 'string',
          description: 'Optional day or date range (e.g. "today", "yesterday", "tomorrow", "Dec 3", "Dec 1-4", "12/1 to 12/5", "last 7 days") to filter polls whose creation or play time falls within the range.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'clear_all_polls',
    description: 'Removes all polls from bot memory and state without deleting them from WhatsApp. Admin only.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'cancel_all_polls',
    description: 'Cancels all active/tracked match polls in the group, unpins them, releases any booked SCVCC courts, deletes the poll messages from WhatsApp, and clears them from bot state (does not delete recurring schedules). Admin only.',
    input_schema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'release_poll_courts',
    description: 'Releases pre-booked courts for an active match poll. Cancels the club reservations with SCVCC, reduces the poll size/slots accordingly, and notifies the group. If all courts are released, the poll is stopped/deleted and the group is notified.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional poll ID, schedule ID, or match time/name of the poll (e.g. "7pm", "Monday 7pm", "rec_1"). If omitted, targets the active poll in this chat.'
        },
        count: {
          type: 'integer',
          description: 'The number of courts to release (e.g. 1, 2). If omitted or if releasing all, set "all" to true.'
        },
        all: {
          type: 'boolean',
          description: 'Set to true to release all courts for the poll, stopping/deleting the poll and notifying the group.'
        },
        court: {
          type: 'string',
          description: 'Optional specific court name or number to release (e.g. "Court 3", "3").'
        },
        keepSize: {
          type: 'boolean',
          description: 'Optional: set to true to preserve the poll size/slots (and keep the poll open) instead of reducing or closing it when releasing courts.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID to manage polls for (when issuing command in DM).'
        }
      }
    }
  },
  {
    name: 'pause_court_cancellation',
    description: 'Pauses automatic low-vote court cancellation (and clears any pending auto-release warning countdown) for an active/posted match poll with pre-booked courts, or for all active polls in the chat. Booked courts remain reserved regardless of vote count until resumed or manually released.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional poll ID, schedule ID (e.g. "rec_1"), or match time/name (e.g. "7pm", "Monday 7pm"). If omitted, auto-selects the active poll with booked courts in this chat.'
        },
        all: {
          type: 'boolean',
          description: 'Set to true (admin only) to pause automatic court cancellation for all active polls with booked courts in the chat.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'resume_court_cancellation',
    description: 'Resumes automatic low-vote court cancellation checkpoints for an active/posted match poll (or all paused polls in the chat) that previously had court cancellation paused.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional poll ID, schedule ID (e.g. "rec_1"), or match time/name (e.g. "7pm", "Monday 7pm"). If omitted, auto-selects the active poll with booked courts in this chat.'
        },
        all: {
          type: 'boolean',
          description: 'Set to true (admin only) to resume automatic court cancellation for all paused polls with booked courts in the chat.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'set_min_keep_courts',
    description: 'Sets the minimum number of pre-booked courts to protect from automatic low-vote court cancellation on an active/posted match poll (or all active polls in the chat for admins). Pass an integer 0–20, "off"/"none" (0, overrides a >0 group default), or "default"/null to revert to the schedule or group default.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional poll ID, schedule ID (e.g. "rec_1"), or match time/name (e.g. "7pm", "Monday 7pm"). If omitted, auto-selects the active poll with booked courts in this chat.'
        },
        minCourtsToKeep: {
          description: 'Minimum number of booked courts to protect from low-vote auto-cancellation (integer 0–20, "off"/"none" for 0, or "default"/null to inherit schedule/group default).'
        },
        all: {
          type: 'boolean',
          description: 'Set to true (admin only) to apply to all active polls with booked courts in the chat.'
        },
        group: {
          type: 'string',
          description: 'Optional group name or JID when calling from a DM.'
        }
      },
      required: ['minCourtsToKeep']
    }
  },
  {
    name: 'cancel_poll',
    description: 'Cancels the active match poll, releases any booked SCVCC courts, and deletes the poll message from WhatsApp.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to cancel and delete. If omitted, cancels the most recent active poll in this chat.'
        }
      }
    }
  },
  {
    name: 'rematch',
    description: 'Regenerates matchups and rotations from the current poll votes with optional pairing constraints.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to regenerate matchups for.'
        },
        pollName: {
          type: 'string',
          description: 'Optional poll name or time keyword (e.g. "8am", "10am", "Tennis 8am") to match the specific poll.'
        },
        fixedPairs: {
          type: 'array',
          items: {
            type: 'array',
            items: { type: 'string' }
          },
          description: '2D array of player name pairs who MUST be partners on the same team across sets (e.g. [["PlayerA", "PlayerB"]]).'
        },
        prebookedCourts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of prebooked courts (e.g. ["Court 2", "Court 3"]) to assign matches to first before unbooked matches (M1, M2).'
        },
        text: {
          type: 'boolean',
          description: 'If true, sends plain text matchups instead of the visual Matchups & Ball Duty infographic card.'
        }
      }
    }
  },
  {
    name: 'get_ball_duty',
    description: 'Views the group\'s 30-day Ball Duty fairness ledger and latest court assignments (stored in the group\'s pair history), or reassigns Ball Duty for a court on the latest matchup draw.',
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['view', 'swap'],
          description: '"view" (default) displays the 30-day Ball Duty ledger and latest court assignments; "swap" reassigns Ball Duty on the latest matchup draw.'
        },
        player: {
          type: 'string',
          description: 'Player name or alias to assign Ball Duty to when action is "swap".'
        },
        court: {
          type: 'string',
          description: 'Optional court title (e.g. "Court 1", "Court 2") when swapping Ball Duty on a multi-court draw.'
        },
        group: {
          type: 'string',
          description: 'Optional group name, alias, or JID when querying or updating from a Direct Message (DM) with the bot.'
        }
      }
    }
  },
  {
    name: 'stop_poll',
    description: 'Stops voting on an active or filled match poll, silences reminders, halts automatic court releases, and sets status to stopped without deleting the poll message from WhatsApp. Matchups can still be generated later.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to stop. If omitted, stops the most recent active or filled match poll in this chat.'
        }
      }
    }
  },
  {
    name: 'resume_poll',
    description: 'Resumes voting, reminders, and automatic court releases for a stopped match poll.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to resume. If omitted, resumes the most recent stopped match poll in this chat.'
        }
      }
    }
  },
  {
    name: 'pause_reminders',
    description: 'Pauses upcoming reminder notifications for a specific match poll or all active match polls in this chat. Any group member can issue this.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to pause reminders for. If omitted, pauses reminders for all active match polls in this chat.'
        }
      }
    }
  },
  {
    name: 'resume_reminders',
    description: 'Resumes upcoming reminder notifications for a specific match poll or all active match polls in this chat. Any group member can issue this.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID to resume reminders for. If omitted, resumes reminders for all active match polls in this chat.'
        }
      }
    }
  },
  {
    name: 'trigger_reminder',
    description: 'Manually sends a match reminder notification for a specific active poll (by poll ID, schedule ID, time, or title) or all active match polls in this chat. Any group member can issue this. Supports force sending even during quiet hours.',
    input_schema: {
      type: 'object',
      properties: {
        pollId: {
          type: 'string',
          description: 'Optional specific poll ID or schedule ID (e.g. "rec_1") to send reminder for. If omitted (along with pollName), sends reminders for all active match polls in this chat.'
        },
        pollName: {
          type: 'string',
          description: 'Optional poll title or time keyword (e.g. "7pm", "Tomorrow 7pm", "Weekend Doubles") to match a specific active poll.'
        },
        force: {
          type: 'boolean',
          description: 'Whether to force sending the reminder even during quiet hours (default: false).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'schedule_recurring_poll',
    description: 'Schedules a recurring tennis match poll to be created and posted automatically on specified days of the week or every day. The poll creation time can be configured uniformly, on a day-of-week basis, or more than 24 hours in advance of match playtime (e.g. play at 7pm on Monday with poll created at Sunday 6pm, 1 day before at 6pm, or 2 days before at 8am).',
      input_schema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional custom title for the recurring poll schedule and its posted poll instances (e.g. "Weekday Tennis", "Friday Night Lights").'
        },
        size: {
          description: 'Total number of players for the match (2 for singles, 4/8/12/16 for doubles, or 1–40 as max player cap when type is "opt_in"), or "auto" to dynamically calculate spots from available/prebooked courts. If omitted with type "opt_in" (or no type), creates an uncapped Yes/No opt-in poll.'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Poll format: "spots" for numbered player slots or "opt_in" for a Yes/No opt-in poll (with optional size cap).'
        },
        matchTime: {
          type: 'string',
          description: 'Time of day when the match takes place (e.g. "7pm", "9am", "6:30pm", "19:00").'
        },
        days: {
          type: 'string',
          description: 'Days of the week when the match takes place (e.g. "everyday", "weekdays", "weekends", "mon-thu", "mon,wed,fri", "tuesdays and thursdays", "saturday"). Defaults to "everyday".'
        },
        postTime: {
          description: 'Optional time/day when the poll should be posted to the group. Can be a same-day time ("8am", "7:30am"), day-of-week specific ("7am on weekdays, 8am on weekends"), or >24h in advance of match play time (e.g. "sunday 6pm" for Monday matches, "1 day before at 6pm", "2 days before at 8am"). If omitted, defaults to 8:00 AM (or 7:00 PM the evening before for early morning matches).'
        },
        postTimesByDay: {
          type: 'object',
          description: 'Optional map of day names or day indices to specific post times (e.g. {"mon": "7am", "tue": "7am", "sat": "8am", "sun": "8am"} or {"weekdays": "7am", "weekends": "8am"}).'
        },
        includeCreator: {
          type: 'boolean',
          description: 'Whether the creator should be automatically added as Player 1 in the recurring poll (default false for automated daily polls).'
        },
        lineupGeneration: {
          type: 'string',
          enum: ['filled', 'fallback', 'manual', 'none'],
          description: "Lineup generation mode: 'filled' (generate lineups when poll is filled), 'fallback' (auto-generate at lineupLeadTime if filled and no manual lineups posted; if manual lineup posted, post it as infographic at lineupLeadTime), 'manual' (read manual lineups posted in chat and post as infographic at lineupLeadTime), or 'none' (disabled — no lineup parsing or generation)."
        },
        lineupLeadTime: {
          type: 'string',
          description: "Configurable amount of time before play time to generate fallback lineups or post manual lineup infographic/reminders (e.g. '30m', '1h', '2 hours'). Defaults to 30 mins."
        },
        reminders: {
          type: 'boolean',
          description: "Whether to enable automated match reminder notifications for poll instances created from this schedule (default: true for single-time schedules, false for multi-time schedules)."
        },
        slotCheck: {
          type: 'boolean',
          description: "Whether to warn if players vote on the same slot (true for separate slots like Player 1, Player 2; false for shared options like Yes/No)."
        },
        courtsStrategy: {
          type: 'string',
          enum: ['book', 'lookup', 'none'],
          description: 'Court handling strategy for recurring polls: "book" (pre-books courts before play time and checks court availability), "lookup" (checks court availability when posting recurring polls without pre-booking), or "none" (no court handling; default).'
        },
        '--pre-allocate-slots': {
          type: 'boolean',
          description: 'Whether to include named voting slots for booking players on prebooked courts in recurring polls. Defaults to false.'
        },
        'pre-allocate-slots': {
          type: 'boolean',
          description: 'Whether to include named voting slots for booking players on prebooked courts in recurring polls. Defaults to false.'
        },
        preAllocateSlots: {
          type: 'boolean',
          description: 'Whether to include named voting slots for booking players on prebooked courts in recurring polls. Defaults to false.'
        },
        'prebooked-spots': {
          type: 'boolean',
          description: 'Legacy alias for pre-allocate-slots.'
        },
        includePrebookedSpots: {
          type: 'boolean',
          description: 'Legacy alias for pre-allocate-slots.'
        },

        preBookCourts: {
          type: 'integer',
          description: "Optional number of courts to pre-book when recurring poll size is 'auto'. If not specified, uses group setting or defaults to 1."
        },
        bookingPlayers: {
          description: 'Optional player names to use for advance court booking. Can be multiple lists for booking more than one court. If omitted, the group configuration default list will be used.'
        },
        bookingStrategy: {
          type: 'string',
          enum: ['advanced', 'instant', 'none'],
          description: 'Optional court booking strategy. Set to "advanced" to pre-book courts in advance according to bookingSchedule.'
        },
        bookingSchedule: {
          type: 'string',
          description: 'Optional schedule specifying when to book courts in advance (e.g. "-7days 7:00AM").'
        },
        startDate: {
          type: 'string',
          description: 'Optional start date for the recurring poll schedule (e.g. "2026-10-15", "10/15/2026", "Oct 15", "tomorrow", "next Monday"). No polls or bookings will be created for matches before this date.'
        },
        endDate: {
          type: 'string',
          description: 'Optional end date for the recurring poll schedule (e.g. "2026-11-15", "11/15/2026", "Nov 15"). No polls or bookings will be created for matches after this date.'
        },
        lookAround: {
          type: 'string',
          description: 'Optional look around period/window around poll start time (e.g. "1 hour", "1h", "30m", "60 mins") to search for prebooked courts and retry court booking across subsequent 30-min start times if needed.'
        },
        maxCourts: {
          type: 'integer',
          description: 'Optional maximum number of courts to use for auto-sized polls (includes prebooked, tentative, and available courts; 4 slots per court).'
        },
        bookingDuration: {
          description: "Court booking duration in minutes: 30, 60, 90 (default), or 120. Also accepts e.g. '60min', '1h', '1.5h', '2h', or 'default'."
        },
        maxOptionsPerPoll: {
          description: "Optional maximum number of options per poll (cannot exceed WhatsApp's limit of 12). Must be a valid player count configuration: 2, 4, 8, or 12 (default: 12, or 'default')."
        },
        minCourtsToKeep: {
          description: "Optional default minimum number of booked courts to keep from automatic low-vote court cancellation for polls created by this schedule (0–20, 'off'/'none' for 0, or 'default'/null to reset)."
        },
        timeSlots: {
          description: "Optional list of multiple play time slots for a multi-time poll (e.g. [\"8am(4)\", \"8:30am+(4)\", \"9:30am(8)\", \"7pm+\"] or [{ time: \"8:30am+\", size: 4 }, { time: \"7pm\", orLater: true }]). A trailing \"+\" on a time denotes that time or later (e.g. \"8:30am+\", \"7pm+\"). Can also be specified directly in when/matchTime as comma-separated times (e.g. \"Saturday 8:30am+, 7pm+\")."
        },
        multiVote: {
          type: "boolean",
          description: "For multi-time polls: whether players can vote for multiple time slots (true, default) or only a single time slot (false)."
        },
        multiSessionMode: {
          type: "string",
          enum: ["independent", "single_session"],
          description: "For multi-time polls: 'independent' (default, players are counted in every time slot they vote for) or 'single_session' (once a player is placed into a filled/resolved session, they are excluded from later sessions in the same poll). If single-vote mode is set, single_session is automatically implied."
        }
        ,
        pin: {
          type: 'boolean',
          description: 'Whether to pin each poll instance created by this recurring schedule (default: false). Unpins automatically when play completes unless unpinAtClosingTime is true.'
        },
        pinDuration: {
          type: 'string',
          description: 'Optional WhatsApp pin duration ("24h", "7d", or "30d") for pinned instances.'
        },
        unpinAtClosingTime: {
          type: 'boolean',
          description: 'Optional: set to true to keep pinned instances pinned until court closing time (default 10:00 PM PT) instead of unpinning when play completes (default: false).'
        }
      },
      required: ['matchTime']
    }
  },
  {
    name: 'modify_recurring_poll',
    description: 'Modifies an existing scheduled recurring match poll (e.g. change time, post time, player spots, days of the week, or auto-matchups). Only the poll creator or group admins can modify it.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll to modify (e.g. "rec_1", "rec_...").'
        },
        modifyInstance: {
          type: 'boolean',
          description: 'Set to true if modifying the active/current poll instance created by this schedule instead of modifying the recurring schedule template.'
        },
        title: {
          type: 'string',
          description: 'Optional new custom title for the recurring poll (or "none"/"clear" to remove).'
        },
        size: {
          description: 'Optional new player count (2 for singles, 4/8/12/16 for doubles, or 1–40 as max player cap when type is "opt_in"), "auto", or null for unlimited Yes/No opt-in.'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Poll format: "spots" for fixed player count or "opt_in" for Yes/No poll.'
        },
        matchTime: {
          type: 'string',
          description: 'Optional new match time (e.g. "7pm", "9am", "6:30pm").'
        },
        postTime: {
          description: 'Optional new post time (e.g. "8am", "7:30am", "7pm", or day-of-week specific like "7am on weekdays, 8am on weekends" or {"weekdays": "7am", "weekends": "8am"}).'
        },
        postTimesByDay: {
          type: 'object',
          description: 'Optional map of day names or day indices to specific post times (e.g. {"mon": "7am", "tue": "7am", "sat": "8am", "sun": "8am"} or {"weekdays": "7am", "weekends": "8am"}).'
        },
        days: {
          type: 'string',
          description: 'Optional new days of week (e.g. "weekdays", "mon-thu", "weekends", "mon,wed,fri", "everyday").'
        },
        lineupGeneration: {
          type: 'string',
          enum: ['filled', 'fallback', 'manual', 'none'],
          description: "Lineup generation mode: 'filled' (generate lineups when poll is filled), 'fallback' (auto-generate at lineupLeadTime if filled and no manual lineups posted; if manual lineup posted, post it as infographic at lineupLeadTime), 'manual' (read manual lineups posted in chat and post as infographic at lineupLeadTime), or 'none' (disabled — no lineup parsing or generation)."
        },
        lineupLeadTime: {
          type: 'string',
          description: "Configurable amount of time before play time to generate fallback lineups or post manual lineup infographic/reminders (e.g. '30m', '1h', '2 hours'). Defaults to 30 mins."
        },
        reminders: {
          type: 'boolean',
          description: "Optional: whether to enable (true) or disable (false) automated match reminders for poll instances."
        },
        slotCheck: {
          type: 'boolean',
          description: "Whether to warn if players vote on the same slot (true for separate slots like Player 1, Player 2; false for shared options like Yes/No)."
        },
        includeCreator: {
          type: 'boolean',
          description: 'Optional: whether to automatically include creator as Player 1.'
        },
        courtsStrategy: {
          type: 'string',
          enum: ['book', 'lookup', 'none'],
          description: 'Optional court handling strategy ("book", "lookup", or "none").'
        },
        '--pre-allocate-slots': {
          type: 'boolean',
          description: 'Optional: whether to include named voting slots for booking players on prebooked courts.'
        },
        'pre-allocate-slots': {
          type: 'boolean',
          description: 'Optional: whether to include named voting slots for booking players on prebooked courts.'
        },
        preAllocateSlots: {
          type: 'boolean',
          description: 'Optional alias for pre-allocate-slots.'
        },
        'prebooked-spots': {
          type: 'boolean',
          description: 'Legacy alias for pre-allocate-slots.'
        },
        includePrebookedSpots: {
          type: 'boolean',
          description: 'Legacy alias for pre-allocate-slots.'
        },

        preBookCourts: {
          type: 'integer',
          description: "Optional number of courts to pre-book when recurring poll size is 'auto'."
        },
        bookingPlayers: {
          description: 'Optional player names to use for advance booking (multiple lists supported for multiple courts).'
        },
        bookingStrategy: {
          type: 'string',
          enum: ['advanced', 'instant', 'none'],
          description: 'Optional new court booking strategy (e.g. "advanced").'
        },
        bookingSchedule: {
          type: 'string',
          description: 'Optional new schedule specifying when to book courts in advance (e.g. "-7days 7:00AM").'
        },
        startDate: {
          type: 'string',
          description: 'Optional new start date (e.g. "2026-10-15", "10/15/2026"), or "none"/"clear" to remove.'
        },
        endDate: {
          type: 'string',
          description: 'Optional new end date (e.g. "2026-11-15", "11/15/2026"), or "none"/"clear" to remove.'
        },
        maxCourts: {
          description: 'Optional maximum number of courts to use for auto-sized polls (e.g. 2, 3), or "none" to remove.'
        },
        bookingDuration: {
          description: "Court booking duration in minutes: 30, 60, 90 (default), or 120. Also accepts e.g. '60min', '1h', '1.5h', '2h', or 'default'."
        },
        maxOptionsPerPoll: {
          description: "Optional maximum number of options per poll (cannot exceed WhatsApp's limit of 12). Must be a valid player count configuration: 2, 4, 8, or 12, or 'default'/null to reset."
        },
        minCourtsToKeep: {
          description: "Optional minimum number of booked courts to keep from automatic low-vote court cancellation for polls created by this schedule (0–20, 'off'/'none' for 0, or 'default'/null to reset)."
        },
        timeSlots: {
          description: "Optional list of multiple play time slots for a multi-time poll (e.g. [\"8am(4)\", \"8:30am+(4)\", \"9:30am(8)\", \"7pm+\"] or [{ time: \"8:30am+\", size: 4 }, { time: \"7pm\", orLater: true }]). A trailing \"+\" on a time denotes that time or later (e.g. \"8:30am+\", \"7pm+\"). Can also be specified directly in when/matchTime as comma-separated times (e.g. \"Saturday 8:30am+, 7pm+\")."
        },
        multiVote: {
          type: "boolean",
          description: "For multi-time polls: whether players can vote for multiple time slots (true, default) or only a single time slot (false)."
        },
        multiSessionMode: {
          type: "string",
          enum: ["independent", "single_session"],
          description: "For multi-time polls: 'independent' (default, players are counted in every time slot they vote for) or 'single_session' (once a player is placed into a filled/resolved session, they are excluded from later sessions in the same poll). If single-vote mode is set, single_session is automatically implied."
        }
        ,
        pin: {
          type: 'boolean',
          description: 'Optional: enable (true) or disable (false) pinning for future poll instances. Disabling unpins currently active pinned instances for this schedule.'
        },
        pinDuration: {
          type: 'string',
          description: 'Optional WhatsApp pin duration ("24h", "7d", or "30d"), or "default" to reset.'
        },
        unpinAtClosingTime: {
          type: 'boolean',
          description: 'Optional: unpin pinned instances at court closing time (true) or when play completes (false, default).'
        }
      },
      required: ['scheduleId']
    }
  },
  {
    name: 'list_recurring_polls',
    description: 'Lists all scheduled recurring match polls in this chat.',
    input_schema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'get_recurring_advance_bookings',
    description: 'Lists upcoming advance court bookings tracked on recurring poll schedules (including auto-booked courts, reservation IDs, players, manually booked courts, and whether the poll has been posted yet). Only group admins or the recurring poll creator can view them.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'Optional recurring schedule ID (e.g. "rec_1") to view advance bookings for a specific schedule.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'limit_poll_slots',
    description: 'Internally sets or limits the number of player slots for an active match poll or recurring poll instance without deleting or modifying the WhatsApp poll message. If votes reach or cross this limit, the poll is marked filled, and any votes exceeding this limit will not be considered (with a warning sent).',
    input_schema: {
      type: 'object',
      properties: {
        targetId: {
          type: 'string',
          description: 'The poll ID, schedule ID (e.g. "rec_mujmt71n"), or poll time/name of the instance to limit.'
        },
        slots: {
          description: 'The new maximum number of slots/players for this poll instance (e.g. 4, 8, 12), "opt-in", "opt-in:8" (capped Yes/No override for recurring schedule), or "reset".'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Optional format for recurring schedule instance override (set to "opt_in" to cap a Yes/No override at `slots` spots).'
        }
      },
      required: ['slots']
    }
  },
  {
    name: 'modify_poll_instance',
    description: 'Modifies a specific active match poll or recurring poll instance (e.g. lineup generation mode, lineup lead time, slot check, reminders, time, spots count, or courts). For settings updates (lineup generation, slot check, reminders) and manual tracked polls, changes are applied in-place keeping the WhatsApp poll message intact without creating a new poll. For structural changes (time, size) on bot-created polls, recreates the poll and replaces the older one.',
    input_schema: {
      type: 'object',
      properties: {
        targetId: {
          type: 'string',
          description: 'The poll ID, schedule ID (e.g. "rec_mujmt71n"), or poll time/name of the instance to modify.'
        },
        pollId: {
          type: 'string',
          description: 'Optional alias for targetId.'
        },
        title: {
          type: 'string',
          description: 'Optional new custom title for this poll instance (or "none"/"clear" to remove).'
        },
        size: {
          description: 'Optional new number of players (2 for singles, 4/8/12/16 for doubles, or 1–40 as max player cap when type is "opt_in"), "auto", or null for unlimited Yes/No opt-in.'
        },
        type: {
          type: 'string',
          enum: ['spots', 'opt_in'],
          description: 'Optional poll format: "spots" for numbered slots or "opt_in" for Yes/No opt-in (with optional size cap).'
        },
        when: {
          type: 'string',
          description: 'Optional new day/time description (e.g. "7:30pm", "Wednesday 8pm", "Tomorrow 6pm").'
        },
        timeWord: {
          type: 'string',
          description: 'Optional new time (e.g. "7:30pm", "8pm").'
        },
        dayWord: {
          type: 'string',
          description: 'Optional new day (e.g. "Wednesday", "tomorrow").'
        },
        lineupGeneration: {
          type: 'string',
          enum: ['filled', 'fallback', 'manual', 'none'],
          description: "Lineup generation mode: 'filled' (generate lineups when poll is filled), 'fallback' (auto-generate at lineupLeadTime if filled and no manual lineups posted; if manual lineup posted, post it as infographic at lineupLeadTime), 'manual' (read manual lineups posted in chat and post as infographic at lineupLeadTime), or 'none' (disabled — no lineup parsing or generation)."
        },
        lineupLeadTime: {
          type: 'string',
          description: "Configurable amount of time before play time to generate fallback lineups or post manual lineup infographic/reminders (e.g. '30m', '1h', '2 hours'). Defaults to 30 mins."
        },
        reminders: {
          type: 'boolean',
          description: "Optional: whether automated match reminder notifications are enabled for this poll instance."
        },
        slotCheck: {
          type: 'boolean',
          description: "Whether to warn if players vote on the same slot (true for separate slots like Player 1, Player 2; false for shared options like Yes/No)."
        },
        courtsStrategy: {
          type: 'string',
          enum: ['book', 'lookup', 'none'],
          description: 'Optional court handling strategy ("book", "lookup", or "none").'
        },
        '--pre-allocate-slots': {
          type: 'boolean',
          description: 'Optional: whether to include named slots for prebooked courts.'
        },
        'pre-allocate-slots': {
          type: 'boolean',
          description: 'Optional: whether to include named slots for prebooked courts.'
        },
        preAllocateSlots: {
          type: 'boolean',
          description: 'Optional alias for pre-allocate-slots.'
        },
        'prebooked-spots': {
          type: 'boolean',
          description: 'Legacy alias for pre-allocate-slots.'
        },

        preBookCourts: {
          type: 'integer',
          description: "Optional number of courts to pre-book when poll size is 'auto'."
        },
        bookingPlayers: {
          description: 'Optional player names to use for advance booking (multiple lists supported for booking more than one court).'
        },
        lookAround: {
          type: 'string',
          description: 'Optional look around period/window around poll start time (e.g. "1 hour", "1h", "30m", "60 mins") to search for prebooked courts and retry court booking across subsequent 30-min start times if needed.'
        },
        maxCourts: {
          description: 'Optional maximum number of courts to use for auto-sized polls (e.g. 2, 3), or "none" to remove.'
        }
        ,
        bookingDuration: {
          description: "Court booking duration in minutes: 30, 60, 90 (default), or 120. Also accepts e.g. '60min', '1h', '1.5h', '2h', or 'default'."
        }
        ,
        maxOptionsPerPoll: {
          description: "Optional maximum number of options per poll (cannot exceed WhatsApp's limit of 12). Must be a valid player count configuration: 2, 4, 8, or 12, or 'default'/null to reset."
        }
        ,
        minCourtsToKeep: {
          description: "Optional minimum number of booked courts to keep from automatic low-vote court cancellation on this poll instance (applied in-place: 0–20, 'off'/'none' for 0, or 'default'/null to reset)."
        },
        pin: {
          type: 'boolean',
          description: 'Optional: pin (true) or unpin (false) this poll instance in WhatsApp.'
        },
        pinDuration: {
          type: 'string',
          description: 'Optional WhatsApp pin duration ("24h", "7d", or "30d") when pinning this instance.'
        },
        unpinAtClosingTime: {
          type: 'boolean',
          description: 'Optional: unpin this poll instance at court closing time (true) or when play completes (false, default).'
        }
      },
      required: ['targetId']
    }
  },
  {
    name: 'pause_recurring_poll',
    description: 'Pauses a scheduled recurring match poll schedule so it will not automatically post polls until resumed, or until a specified date after which it resumes automatically. Can be paused by the schedule creator or group admins. Set scheduleId to "all" to pause all recurring polls.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll to pause (e.g. "rec_1", "rec_mujmt71n") or "all" to pause all recurring schedules.'
        },
        untilDate: {
          type: 'string',
          description: 'Optional date or day until which the recurring poll is paused, after which it automatically resumes (e.g. "10/25/2026", "2026-10-25", "Oct 25", "Monday", "tomorrow"). If omitted, paused indefinitely until manually resumed.'
        }
      }
    }
  },
  {
    name: 'resume_recurring_poll',
    description: 'Resumes a paused recurring match poll schedule so it resumes automatic poll posting. Can be resumed by the schedule creator or group admins. Set scheduleId to "all" to resume all recurring polls.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll to resume (e.g. "rec_1", "rec_mujmt71n") or "all" to resume all recurring schedules.'
        }
      }
    }
  },
  {
    name: 'skip_recurring_poll_instance',
    description: 'Skips one or more specified upcoming instances (or the next N upcoming instances) of a scheduled recurring match poll without pausing or disabling future recurring schedules. If an instance was already created as an active poll on WhatsApp, it is cancelled and deleted. Subsequent instances remain active.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll (e.g. "rec_1", "rec_mujmt71n"). If omitted and only one schedule exists, it will be automatically selected.'
        },
        count: {
          type: 'integer',
          description: 'Optional number of upcoming instances to skip (e.g. 1, 2, 3). Defaults to 1.'
        },
        targetDayOrDate: {
          type: 'string',
          description: 'Optional specific day of week (e.g. "wednesday", "tomorrow") or date (e.g. "2026-10-07", "10/7") of the instance to skip. If omitted, skips the next upcoming instance(s).'
        }
      }
    }
  },
  {
    name: 'unskip_recurring_poll_instance',
    description: 'Restores one or more previously skipped instances (or all skipped instances) for a scheduled recurring match poll so they will post automatically as scheduled.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll (e.g. "rec_1", "rec_mujmt71n"). If omitted and only one schedule exists, it will be automatically selected.'
        },
        targetDayOrDate: {
          type: 'string',
          description: 'Optional specific day, date, count (e.g. "2"), or "all" to unskip. If omitted, restores the first skipped instance.'
        }
      }
    }
  },
  {
    name: 'cancel_recurring_poll',
    description: 'Cancels and deletes a scheduled recurring daily match poll by its schedule ID. Only the poll creator or group admins can cancel it.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The schedule ID of the recurring poll to cancel (e.g. "rec_1", "sched_abc").'
        }
      },
      required: ['scheduleId']
    }
  },
  {
    name: 'trigger_recurring_poll',
    description: 'Manually creates and posts a missed or upcoming instance of a scheduled recurring match poll right now. Only the schedule creator or group admins can trigger it.',
    input_schema: {
      type: 'object',
      properties: {
        scheduleId: {
          type: 'string',
          description: 'The recurring schedule ID to trigger (e.g. "rec_1"). If omitted and only one schedule exists for the chat, it is auto-selected.'
        },
        targetDayOrDate: {
          type: 'string',
          description: 'Optional target match day or date (e.g. "today", "tomorrow", "Tuesday", "next Friday", "12/08", "2026-12-08"). If omitted, triggers the next upcoming or missed match instance.'
        },
        force: {
          type: 'boolean',
          description: 'Set to true to replace an existing active poll for that date or post even if match time today has passed (default: false).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or JID when triggering from a DM.'
        }
      }
    }
  },
  {
    name: 'clear_all_recurring_polls',
    description: 'Clears and deletes all scheduled recurring daily match polls in this chat. Admin only.',
    input_schema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_court_bookings',
    description: 'Retrieves the court schedule and member bookings/reservations (player names, court number, match type, and duration) at Silver Creek Valley Country Club (SCVCC) for tennis or pickleball courts.',
    input_schema: {
      type: 'object',
      properties: {
        when: {
          type: 'string',
          description: 'Date or day description (e.g. "today", "tomorrow", "Saturday", "9/26/2026"). Defaults to today.'
        },
        time: {
          type: 'string',
          description: 'Optional time or period filter (e.g. "6pm", "7:00 PM", "9am", "morning", "afternoon", "evening").'
        },
        court: {
          type: 'string',
          description: 'Optional specific court filter (e.g. "Court 2", "Court 4", "Pickleball 1").'
        },
        sport: {
          type: 'string',
          description: 'Sport type: "tennis" (default), "pickleball", or "all".'
        },
        player: {
          type: 'string',
          description: 'Optional player name filter to check when a specific player is booked.'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or WhatsApp JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: 'check_court_availability',
    description: 'Checks real-time court status and available open slots at Silver Creek Valley Country Club (SCVCC) for tennis courts (Courts 1-6) and pickleball courts.',
    input_schema: {
      type: 'object',
      properties: {
        when: {
          type: 'string',
          description: 'Date or day description to check (e.g. "today", "tomorrow", "Saturday", "9/26/2026"). Defaults to today.'
        },
        time: {
          type: 'string',
          description: 'Optional time or period filter (e.g. "6pm", "7:00 PM", "9am", "morning", "afternoon", "evening").'
        },
        court: {
          type: 'string',
          description: 'Optional specific court filter (e.g. "Court 2", "Court 4", "Pickleball 1").'
        },
        sport: {
          type: 'string',
          description: 'Sport type: "tennis" (Courts 1-6, default) or "pickleball" (Pickleball Courts) or "all".'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or WhatsApp JID when calling from a DM.'
        }
      }
    }
  },

  {
    name: "modify_court_reservation",
    description: "Modifies an existing court booking/reservation at Silver Creek Valley Country Club (SCVCC), such as changing the court, time, date, players, or party size, and updates the saved state in active polls.",
    input_schema: {
      type: "object",
      properties: {
        reservationId: {
          type: "string",
          description: "The reservation ID to modify (e.g. \"194617\"). If omitted, court name and date/time can be used to identify the reservation from active polls."
        },
        court: {
          type: "string",
          description: "New court name to move the reservation to (e.g. \"Court 1\", \"Court 3\", \"Court 5\")."
        },
        targetCourt: {
          type: "string",
          description: "Existing court name to modify if reservation ID is unknown (e.g. \"Court 2\")."
        },
        time: {
          type: "string",
          description: "New start time (e.g. \"7:00 PM\", \"7pm\", \"9am\")."
        },
        date: {
          type: "string",
          description: "New date string (e.g. \"11/4/2026\", \"tomorrow\", \"Friday\")."
        },
        when: {
          type: "string",
          description: "Date/time description (e.g. \"tomorrow 7pm\")."
        },
        players: {
          type: "array",
          items: { type: "string" },
          description: "New list of players for the reservation."
        },
        partySize: {
          type: "string",
          description: "\"Doubles\" or \"Singles\"."
        },
        duration: {
          type: "string",
          description: "New duration (e.g. \"90 Minutes\", \"60 Minutes\")."
        },
        group: {
          type: "string",
          description: "Target group name or WhatsApp JID to modify the court reservation for (group admin or superadmin only)."
        }
      }
    }
  },
  {
    name: "cancel_court_reservation",
    description: "Cancels a tennis or pickleball court reservation at Silver Creek Valley Country Club (SCVCC) by reservation ID.",
    input_schema: {
      type: "object",
      properties: {
        reservationId: {
          type: "string",
          description: "The reservation ID to cancel (e.g. \"194192\", \"194147\")."
        },
        group: {
          type: "string",
          description: "Optional target group name or WhatsApp JID when cancelling from a DM (group admin or superadmin only)."
        }
      },
      required: ["reservationId"]
    }
  },
  {
    name: 'pause_court_bookings',
    description: 'Pauses court bookings (pre-booking and direct bookings) for a specific WhatsApp group or for all groups (superadmin only). Group admins can pause for their own group; superadmin can pause for any group or all groups.',
    input_schema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Group name or JID to pause court bookings for. Omit to pause for the current group, or set all=true for all groups.'
        },
        all: {
          type: 'boolean',
          description: 'Whether to pause court bookings across all groups (superadmin only).'
        }
      }
    }
  },
  {
    name: 'resume_court_bookings',
    description: 'Resumes court bookings (pre-booking and direct bookings) for a specific WhatsApp group or for all groups (superadmin only). Group admins can resume for their own group; superadmin can resume for any group or all groups.',
    input_schema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Group name or JID to resume court bookings for. Omit to resume for the current group, or set all=true for all groups.'
        },
        all: {
          type: 'boolean',
          description: 'Whether to resume court bookings across all groups (superadmin only).'
        }
      }
    }
  },
  {
    name: 'get_court_webcam',
    description: 'Retrieves and sends a live photo snapshot (or 10-second video clip) of the tennis courts at Silver Creek Valley Country Club (SCVCC). Call this tool whenever a user asks to see the court webcam, snapshot photo, check the camera feed, or see live conditions on the court (e.g. "show court webcam", "check webcam", "is it raining on the courts", "can I see the court camera", "show court video clip"). Default format is photo snapshot; set format="video" only when video/clip is specifically asked. Do not include live player links in user responses.',
    input_schema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['photo', 'video'],
          description: 'Format to retrieve: "photo" (default, instant snapshot) or "video" (10s video clip).'
        },
        group: {
          type: 'string',
          description: 'Optional target group name or WhatsApp JID when calling from a DM.'
        }
      }
    }
  },
  {
    name: "list_groups",
    description: "Lists all WhatsApp groups the bot is currently a participating member of, showing group names, WhatsApp JIDs, participant counts, and configuration status. Superadmin only via DM.",
    input_schema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "add_group",
    description: "Adds a WhatsApp group to the bot configuration (groups.json) and whitelist. Accepts group name or JID. Superadmin only via DM.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "WhatsApp group name/subject (or display name). If JID is not provided, the bot will search participating WhatsApp groups matching this name."
        },
        jid: {
          type: "string",
          description: "WhatsApp group JID (e.g. 120363403838804497@g.us). Optional if name is provided."
        },
        sport: {
          type: "string",
          enum: ["tennis", "pickleball"],
          description: "Default sport for the group."
        },
        courtBookingEnabled: {
          type: "boolean",
          description: "Whether court booking is enabled."
        },
        ratingProvider: {
          type: "string",
          description: "External dynamic rating provider for this group: 'thetennisdesk' (The Tennis Desk, default; falls back to TennisRecord), 'tennisrecord' (TennisRecord first; falls back to The Tennis Desk), 'none' (disable external lookups), or 'default'/null to reset."
        },
        tennisRecordEnabled: {
          type: "boolean",
          description: "Legacy boolean flag for enabling/disabling external rating fetches (prefer ratingProvider)."
        },
        defaultRating: {
          description: "Default starting rating for unrated players or TennisRecord fallbacks in this group (valid: 2.5 to 4.5, defaults to 3.0, or 'default'/null to reset)."
        },
        courtConfig: {
          type: "string",
          description: "Court configuration name from courts.json (e.g. 'SCVCC'), used for court booking/lookup (when courtBookingEnabled is true) and court metadata such as weather location and closing time."
        },
        autoMatchups: {
          type: "boolean",
          description: "Whether automatic player matchups are enabled."
        },
        directCourtBookingAccounts: {
          type: "array",
          items: { type: "string" },
          description: "Member full names authorized for direct court booking."
        },
        tentativeBookingTitles: {
          type: "array",
          items: { type: "string" },
          description: "Court booking titles that should be treated as tentative courts if booked (e.g. ['Club Event', 'Clinic'])."
        },
        clubClosedTitles: {
          type: "array",
          items: { type: "string" },
          description: "Court booking titles or regex patterns (e.g. ['Club Closed', '/Holiday/i']) indicating the club is closed during that time."
        },
        preBookCourts: {
          type: "integer",
          description: "Number of courts to pre-book when poll size is 'auto' (defaults to 1 if not specified)."
        },
        defaultBookingPlayers: {
          description: "Default list of player names for pre-booking courts. Can be an array of player names (e.g. ['P1', 'P2']) or array of arrays for booking multiple courts (e.g. [['P1', 'P2'], ['P3', 'P4']])."
        },
        notifications: {
          type: "array",
          items: { type: "string" },
          description: "WhatsApp LIDs authorized to receive court booking confirmations, cancellation messages, and player inactivity notifications for this group."
        },
        inactivityPeriod: {
          type: "integer",
          description: "Inactivity period in number of weeks (defaults to 12 weeks)."
        },
        bookingCourtPreference: {
          type: "array",
          items: { type: "integer" },
          description: "Preferred order of courts to book if available (e.g. [2, 3, 1, 5, 6])."
        },
        bookingStrategy: {
          type: "string",
          description: "Optional court booking strategy for this group ('advanced', 'instant', or 'none')."
        },
        bookingSchedule: {
          type: "string",
          description: "Optional schedule specifying when to book courts in advance (e.g. '-7days 7:00AM')."
        },
        maxOptionsPerPoll: {
          description: "Optional default maximum number of options per poll for this group (cannot exceed WhatsApp's limit of 12). Must be 2, 4, 8, or 12."
        },
        leaderboardScoring: {
          type: "string",
          description: "Leaderboard points scoring mode for this group: 'raw' (standard 0-16 set points, default), 'scaled' (rating-scaled multiplier [0.70-1.30] on win/loss points), or 'elo' (Elo expected-vs-actual performance score centered at 8.0)."
        },
        leaderboardMinSets: {
          description: "Minimum number of decided sets required for a player to qualify for top leaderboard ranks ahead of provisional (< min) players (default: 5, valid: 0-100 where 0/'off' disables the threshold, or 'default'/null to reset)."
        },
        recurringPostGraceMinutes: {
          description: "Grace window in minutes after a recurring poll's scheduled posting time during which late/retry sweeps may still post (default: 90, valid: 1-1440 or durations like '90m', '2h', or 'default'/null to reset)."
        },
        playDuration: {
          description: "Default play duration in minutes for court bookings (mapped to 30, 60, 90, or 120 mins) and weather forecast chart play windows (default: 90, valid: 15-720 or durations like '90m', '2h', '1h 30m', or 'default'/null to reset)."
        },
        chatHistoryRetentionDays: {
          description: "Chat message history retention window in days for data/chat-history (default: 14, valid: 1-3650 or durations like '14d', '2w', or 'default'/null to reset)."
        },
        pollStateRetentionDays: {
          description: "Poll state and orphaned poll message retention window in days for active/expired polls, slot overrides, and data/poll-states (default: 14, valid: 1-3650 or durations like '14d', '2w', or 'default'/null to reset)."
        },
        scoresRetentionMonths: {
          description: "Scores and pair-history retention window in calendar months (0 = keep no scores/draws, 1 = keep current month and previous month until its leaderboard is posted [default], 2+ = keep N prior calendar months plus current month until each boundary leaderboard posts, or 'default'/null to reset)."
        },
        maxLlmCallsPerDay: {
          description: "Maximum number of LLM (Claude) calls allowed per day for this group in Pacific Time to limit costs (integer >= 0 where 0 disables LLM calls, 'unlimited' for no limit, or 'default'/null to reset)."
        },
        minPlayersToKeepCourt: {
          description: "Minimum number of players on a doubles court to keep it from auto-cancellation at release checkpoints (valid: 2, 3 [default], or 4, or 'default'/null to reset). When set to 2, 2 votes keeps 1 court, 6 keeps 2 courts, 10 keeps 3 courts."
        }
        ,
        minCourtsToKeep: {
          description: "Minimum number of pre-booked courts to protect from automatic low-vote court cancellation by default for polls in this group (0–20 where 0/'off' disables the floor [default], or 'default'/null to reset)."
        }
      }
    }
  },
  {
    name: "remove_group",
    description: "Removes a WhatsApp group from the bot configuration (groups.json) and whitelist. Superadmin only via DM.",
    input_schema: {
      type: "object",
      properties: {
        jidOrName: {
          type: "string",
          description: "WhatsApp group JID or group name to remove."
        }
      },
      required: ["jidOrName"]
    }
  },
  {
    name: "update_group_config",
    description: "Updates configuration settings for a WhatsApp group in groups.json. Superadmin only via DM.",
    input_schema: {
      type: "object",
      properties: {
        jidOrName: {
          type: "string",
          description: "WhatsApp group JID or group name to update."
        },
        name: {
          type: "string",
          description: "New display name."
        },
        alias: {
          type: "string",
          description: "Short alias for the group."
        },
        sport: {
          type: "string",
          enum: ["tennis", "pickleball"],
          description: "Sport for the group."
        },
        courtBookingEnabled: {
          type: "boolean",
          description: "Whether court booking is enabled."
        },
        ratingProvider: {
          type: "string",
          description: "External dynamic rating provider for this group: 'thetennisdesk' (The Tennis Desk, default; falls back to TennisRecord), 'tennisrecord' (TennisRecord first; falls back to The Tennis Desk), 'none' (disable external lookups), or 'default'/null to reset."
        },
        tennisRecordEnabled: {
          type: "boolean",
          description: "Legacy boolean flag for enabling/disabling external rating fetches (prefer ratingProvider; or 'default'/null to reset)."
        },
        defaultRating: {
          description: "Default starting rating for unrated players or TennisRecord fallbacks in this group (valid: 2.5 to 4.5, defaults to 3.0, or 'default'/null to reset)."
        },
        courtConfig: {
          type: "string",
          description: "Court configuration name from courts.json (e.g. 'SCVCC'), used for court booking/lookup (when courtBookingEnabled is true) and court metadata such as weather location and closing time."
        },
        autoMatchups: {
          type: "boolean",
          description: "Whether automatic player matchups are enabled."
        },
        directCourtBookingAccounts: {
          type: "array",
          items: { type: "string" },
          description: "Authorized member full names for direct court booking."
        },
        ignoredCourts: {
          type: "array",
          items: { type: "string" },
          description: "Courts to ignore."
        },
        tentativeBookingTitles: {
          type: "array",
          items: { type: "string" },
          description: "Court booking titles that should be treated as tentative courts if booked (e.g. ['Club Event', 'Clinic'])."
        },
        clubClosedTitles: {
          type: "array",
          items: { type: "string" },
          description: "Court booking titles or regex patterns (e.g. ['Club Closed', '/Holiday/i']) indicating the club is closed during that time."
        },
        preBookCourts: {
          type: "integer",
          description: "Number of courts to pre-book when poll size is 'auto' (defaults to 1 if not specified)."
        },
        defaultBookingPlayers: {
          description: "Default list of player names for pre-booking courts. Can be an array of player names (e.g. ['P1', 'P2']) or array of arrays for multiple courts (e.g. [['P1', 'P2'], ['P3', 'P4']])."
        },
        notifications: {
          type: "array",
          items: { type: "string" },
          description: "WhatsApp LIDs authorized to receive court booking confirmations, cancellation messages, and player inactivity notifications for this group."
        },
        inactivityPeriod: {
          type: "integer",
          description: "Inactivity period in number of weeks (defaults to 12 weeks)."
        },
        bookingCourtPreference: {
          type: "array",
          items: { type: "integer" },
          description: "Preferred order of courts to book if available (e.g. [2, 3, 1, 5, 6])."
        },
        bookingStrategy: {
          type: "string",
          description: "Optional court booking strategy for this group ('advanced', 'instant', or 'none')."
        },
        bookingSchedule: {
          type: "string",
          description: "Optional schedule specifying when to book courts in advance (e.g. '-7days 7:00AM')."
        },
        maxOptionsPerPoll: {
          description: "Optional default maximum number of options per poll for this group (cannot exceed WhatsApp's limit of 12). Must be 2, 4, 8, or 12, or 'default'/null to reset."
        },
        leaderboardScoring: {
          type: "string",
          description: "Leaderboard points scoring mode for this group: 'raw' (standard 0-16 set points, default), 'scaled' (rating-scaled multiplier [0.70-1.30] on win/loss points), 'elo' (Elo expected-vs-actual performance score centered at 8.0), or 'default'/null to reset."
        },
        leaderboardMinSets: {
          description: "Minimum number of decided sets required for a player to qualify for top leaderboard ranks ahead of provisional (< min) players (default: 5, valid: 0-100 where 0/'off' disables the threshold, or 'default'/null to reset)."
        },
        recurringPostGraceMinutes: {
          description: "Grace window in minutes after a recurring poll's scheduled posting time during which late/retry sweeps may still post (default: 90, valid: 1-1440 or durations like '90m', '2h', or 'default'/null to reset)."
        },
        playDuration: {
          description: "Default play duration in minutes for court bookings (mapped to 30, 60, 90, or 120 mins) and weather forecast chart play windows (default: 90, valid: 15-720 or durations like '90m', '2h', '1h 30m', or 'default'/null to reset)."
        },
        chatHistoryRetentionDays: {
          description: "Chat message history retention window in days for data/chat-history (default: 14, valid: 1-3650 or durations like '14d', '2w', or 'default'/null to reset)."
        },
        pollStateRetentionDays: {
          description: "Poll state and orphaned poll message retention window in days for active/expired polls, slot overrides, and data/poll-states (default: 14, valid: 1-3650 or durations like '14d', '2w', or 'default'/null to reset)."
        },
        scoresRetentionMonths: {
          description: "Scores and pair-history retention window in calendar months (0 = keep no scores/draws, 1 = keep current month and previous month until its leaderboard is posted [default], 2+ = keep N prior calendar months plus current month until each boundary leaderboard posts, or 'default'/null to reset)."
        },
        maxLlmCallsPerDay: {
          description: "Maximum number of LLM (Claude) calls allowed per day for this group in Pacific Time to limit costs (integer >= 0 where 0 disables LLM calls, 'unlimited' for no limit, or 'default'/null to reset)."
        },
        minPlayersToKeepCourt: {
          description: "Minimum number of players on a doubles court to keep it from auto-cancellation at release checkpoints (valid: 2, 3 [default], or 4, or 'default'/null to reset). When set to 2, 2 votes keeps 1 court, 6 keeps 2 courts, 10 keeps 3 courts."
        }
        ,
        minCourtsToKeep: {
          description: "Minimum number of pre-booked courts to protect from automatic low-vote court cancellation by default for polls in this group (0–20 where 0/'off' disables the floor [default], or 'default'/null to reset)."
        }
      },
      required: ["jidOrName"]
    }
  },
  {
    name: "get_group_config",
    description: "Retrieves configuration details for one or all groups from groups.json. Superadmin only via DM.",
    input_schema: {
      type: "object",
      properties: {
        jidOrName: {
          type: "string",
          description: "Optional group JID or name. If omitted, returns all configured groups."
        }
      }
    }
  },
  {
    name: "get_player_activity",
    description: "Sends a visual Player or Club Activity infographic (or returns plain text when textOnly=true) showing latest recorded activity (played in a lineup or match score report, voted in a poll, or sent a message) and weekly engagement swimlanes or club health drill-downs.",
    input_schema: {
      type: "object",
      properties: {
        player: {
          type: "string",
          description: "Optional player name or identifier (shows 3-swimlane weekly activity matrix). If omitted, shows group recency timeline (or club health & spotlight overview for >24 members)."
        },
        filter: {
          type: "string",
          enum: ["active", "cooling", "atrisk", "inactive"],
          description: "Optional inactivity tier drill-down filter for group view ('active', 'cooling' 50%, 'atrisk' 75%, or 'inactive' 100%+)."
        },
        all: {
          type: "boolean",
          description: "Set true to send a paginated 48-per-page full roster grid for large groups instead of the 1-page health & spotlight overview."
        },
        textOnly: {
          type: "boolean",
          description: "Set true to return plain text activity output instead of sending an infographic image."
        },
        group: {
          type: "string",
          description: "Optional group name, alias, or JID when querying from a Direct Message (DM) with the bot."
        }
      }
    }
  },
  {
    name: "get_latest_activity",
    description: "Retrieves the single latest activity time and type (played via lineup or score report, voted, or messaged) for a player or all players.",
    input_schema: {
      type: "object",
      properties: {
        player: {
          type: "string",
          description: "Optional player name or identifier. If omitted, lists single latest activity for all players."
        },
        textOnly: {
          type: "boolean",
          description: "Plain text output flag (always returns text)."
        },
        group: {
          type: "string",
          description: "Optional group name, alias, or JID when querying from a Direct Message (DM) with the bot."
        }
      }
    }
  },
  {
    name: "get_inactive_players",
    description: "Lists inactive players whose last activity time is before a configured time period for the group from the latest activity time.",
    input_schema: {
      type: "object",
      properties: {
        period: {
          type: "string",
          description: "Optional inactivity time window in weeks or duration (e.g. 4, '4w', '6w', '30d'). Defaults to group configuration in weeks or 12 weeks."
        },
        textOnly: {
          type: "boolean",
          description: "Plain text output flag (always returns text)."
        },
        group: {
          type: "string",
          description: "Optional group name, alias, or JID when querying from a Direct Message (DM) with the bot."
        }
      }
    }
  }
];

// Attach cache_control to the last tool so Anthropic caches all tool definitions as a single prefix block
const CACHED_CLAUDE_TOOLS = CLAUDE_TOOLS.map((tool, idx) =>
  idx === CLAUDE_TOOLS.length - 1 ? { ...tool, cache_control: { type: 'ephemeral' } } : tool
);

module.exports = {
  CLAUDE_TOOLS,
  CACHED_CLAUDE_TOOLS
};
