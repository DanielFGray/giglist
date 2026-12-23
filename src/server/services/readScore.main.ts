/**
 * `draftFromScore` as a program, so `ScoreDrafter` can kill it: the file on
 * standard input, the draft as JSON on the last line of standard output. A file
 * that cannot be read exits non-zero.
 */
import { draftFromScore } from "./draftFromScore"

const draft = draftFromScore(await Bun.stdin.bytes())
process.stdout.write(`\n${JSON.stringify(draft)}`)
