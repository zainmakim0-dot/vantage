import { Jost } from 'next/font/google'

// One family for the whole interface: a light geometric face in the line of the lettering
// used on mid-century star charts and flight instruments.
export const jost = Jost({
  subsets: ['latin'],
  weight: ['300', '400', '500'],
  display: 'swap',
})
