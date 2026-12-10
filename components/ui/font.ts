import { Archivo } from 'next/font/google'

// One family for the whole interface, used across its width axis the way an instrument panel
// uses one alphabet at several widths: tall narrow figures for readings, a wide cut for the
// name, the normal width for sentences.
export const face = Archivo({
  subsets: ['latin'],
  axes: ['wdth'],
  display: 'swap',
})

/** Older name, still imported by the about page. */
export const jost = face
