import { useState } from "react"
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components"
import { button } from "./ui/button"

/**
 * The prompt shown before work would be dropped: Save stores it, Discard drops
 * it, Keep editing stays. The caller owns what each choice does, so the same
 * dialog serves the edit bar's Discard and a navigation held by the router.
 */
export function LeaveDialog({
  message,
  saveLabel = "Save changes",
  onSave,
  onDiscard,
  onKeep,
}: {
  message: string
  saveLabel?: string
  onSave: () => void | Promise<void>
  onDiscard: () => void
  onKeep: () => void
}) {
  // One save at a time: the dialog stays up while a held navigation saves.
  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      await onSave()
    } finally {
      setSaving(false)
    }
  }
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onKeep()
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-[10vh]"
    >
      <Modal className="w-full max-w-md rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-5 shadow-xl outline-none">
        <Dialog aria-label="Unsaved changes" className="outline-none">
          <Heading slot="title" className="text-lg font-semibold">
            Unsaved changes
          </Heading>
          <p data-pwid="leave-message" className="mt-2 text-sm text-zinc-400">
            {message}
          </p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button data-pwid="leave-keep" type="button" onClick={onKeep} className={button({ size: "lg" })}>
              Keep editing
            </button>
            <button data-pwid="leave-discard" type="button" onClick={onDiscard} className={button({ tone: "danger", size: "lg" })}>
              Discard
            </button>
            <button
              data-pwid="leave-save"
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className={button({ tone: "accent", size: "lg" })}
            >
              {saving ? "Saving…" : saveLabel}
            </button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
