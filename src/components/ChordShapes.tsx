import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from "react"
import { Dialog } from "react-aria-components"
import { degrees } from "gigbag.js/charts/degrees"
import { numeral } from "gigbag.js/charts/numeral"
import { spell } from "gigbag.js/charts/spelling"
import { voicings } from "gigbag.js/charts/voicing"
import { writeFrets } from "gigbag.js/charts/fretting"
import { ChordDiagram } from "./ChordDiagram"
import { ChordStaffBlock } from "./ChordStaff"
import { ChordPianoBlock } from "./PianoDiagram"
import { playChord, preloadChordPlayer } from "~/audio/chord"
import { Popover } from "./ui/Popover"

/** Which chords of a chart show a diagram when tapped: guitar, staff, piano, or none. */
export type ChordDiagrams = "guitar" | "staff" | "piano" | "off"

/**
 * The shapes for one chord name: guitar diagrams, or the same chord as stacked
 * notes on a staff, or as pressed keys on a piano.
 *
 * A name the player cannot read, or one no hand can hold, has no shape: the
 * panel says so instead of showing nothing. Each guitar shape names the degree
 * of every note it sounds, open strings included, and the chord's Roman numeral
 * sits under its name when the chart is shown in a known key. With staff or
 * piano, the panel draws the chord's tones in place of the guitar diagrams; the name and
 * numeral lines stay. The row scrolls sideways when it is wider than the
 * screen, so a chord near the right edge still shows every shape. The panel is
 * a non-modal popover anchored to the chord that opened it with CSS anchor
 * positioning, so it follows the chord when the chart scrolls instead of
 * closing; the player can pick another chord without dismissing it, and it is
 * a dialog so focus moves into the shapes and returns to the chord when it
 * closes. The diagrams take the chart's text color, so they read on the light
 * page and on stage; on stage the popover wears the stage palette too.
 *
 * The prop is `shownKey`, not `key`: React takes a `key` prop for itself and
 * never hands it to a component.
 */
export function ChordShapes({
  name,
  shownKey,
  diagrams = "guitar",
  triggerRef,
  anchor,
  onOpenChange,
}: {
  name: string
  shownKey: string | null
  diagrams?: ChordDiagrams
  /** The chord button the panel hangs under. */
  triggerRef: RefObject<HTMLElement | null>
  /** The CSS anchor name the chord button declares. */
  anchor: string
  onOpenChange: (open: boolean) => void
}) {
  const chord = useMemo(() => {
    const spelled = spell(name)
    if (spelled === null) return null
    return { spelled, shapes: diagrams === "guitar" ? voicings(spelled) : null }
  }, [name, diagrams])
  const chordNumeral = numeral(name, shownKey)
  const label = `${name} on ${diagrams === "off" ? "guitar" : diagrams}`
  useEffect(() => {
    preloadChordPlayer()
  }, [])

  // React Aria's non-modal popover closes on scroll because it positions itself;
  // this panel follows its chord through CSS anchor positioning instead. Ignore
  // that dismissal by marking the scroll before React Aria's window listener runs.
  const scrollClose = useRef(false)
  useLayoutEffect(() => {
    let timer: number | undefined
    const onScroll = (event: Event) => {
      const target = event.target
      if (triggerRef.current && target instanceof Node && !target.contains(triggerRef.current)) return
      scrollClose.current = true
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        scrollClose.current = false
      }, 0)
    }
    window.addEventListener("scroll", onScroll, true)
    return () => {
      window.removeEventListener("scroll", onScroll, true)
      window.clearTimeout(timer)
    }
  }, [triggerRef])
  const onOpenChangeSafely = (open: boolean) => {
    if (!open && scrollClose.current) return
    onOpenChange(open)
  }
  // A panel opened on stage keeps the stage's dark palette after portaling out.
  const inStage = triggerRef.current !== null && triggerRef.current.closest(".stage") !== null

  return (
    <Popover
      triggerRef={triggerRef}
      isOpen
      onOpenChange={onOpenChangeSafely}
      isNonModal
      shouldUpdatePosition={false}
      style={{ ...placement(anchor), top: undefined, left: undefined }}
      className={`z-50 w-max max-w-[calc(100vw-2rem)] ${inStage ? "stage text-zinc-100" : ""}`}
    >
      <Dialog data-pwid="chord-shapes" aria-label={label} className="bg-[var(--color-surface-raised)] p-2 outline-none">
        {diagrams === "staff" || diagrams === "piano" ? (
          chord === null ? (
            <div data-pwid="chord-shapes-none" className="text-xs">{`No notes for ${name}`}</div>
          ) : diagrams === "staff" ? (
            <ChordStaffBlock name={name} spelling={chord.spelled} shownKey={shownKey} />
          ) : (
            <ChordPianoBlock name={name} spelling={chord.spelled} shownKey={shownKey} />
          )
        ) : chord === null || chord.shapes === null || chord.shapes.length === 0 ? (
          <div data-pwid="chord-shapes-none" className="text-xs">{`No guitar shape for ${name}`}</div>
        ) : (
          <div className="flex gap-3 overflow-x-auto">
            {chord.shapes.map((shape, index) => (
              <ChordDiagram
                key={writeFrets(shape.frets)}
                frets={shape.frets}
                name={index === 0 ? name : undefined}
                numeral={index === 0 ? (chordNumeral ?? undefined) : undefined}
                labels={degrees(chord.spelled, shape)}
                onClick={() => void playChord(shape.frets)}
              />
            ))}
          </div>
        )}
      </Dialog>
    </Popover>
  )
}

/** Places a fixed panel under the element named `anchor`, flipped sideways when it would leave the window. */
export function placement(anchor: string): CSSProperties {
  return {
    position: "fixed",
    positionAnchor: anchor,
    positionArea: "bottom span-right",
    positionTryFallbacks: "flip-inline",
    maxWidth: "calc(100vw - 2rem)",
    margin: 4,
  } as CSSProperties
}
