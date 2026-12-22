// #140: `relay listen` follows the night guard. Tests that start it from the real checkout run at a fixed
// time with no shutdown signal (a Saturday before a Sunday), so neither the clock nor this PC's
// config/local/night-guard.json changes their result. Every child environment starts from process.env.
process.env.NIGHT_GUARD_NOW = "2000-01-01T12:00";
