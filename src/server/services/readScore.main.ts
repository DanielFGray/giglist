/**
 * Reading a score as a program, so `ScoreDrafter` can kill it: the file on
 * standard input, what the argument asks for (`draft` or `timeline`) as JSON on
 * the last line of standard output. A file that cannot be read exits non-zero.
 */
import { scoreTimeline } from "./alignment/timeline"
import { draftFromScore } from "./draftFromScore"

const read = process.argv[2] === "timeline" ? scoreTimeline : draftFromScore
process.stdout.write(`\n${JSON.stringify(read(await Bun.stdin.bytes()))}`)
