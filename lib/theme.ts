// Shared colours so the globe layers and the interface agree. Owned by the interface lane.
export const LAYER_COLORS = {
  satellites: '#8fd3ff', // ice blue
  aircraft: '#ffcf6b', // amber
  quakes: '#c4a1ff', // violet, kept well away from the alert red
  alert: '#ff4a5e',
  selected: '#ffffff',
} as const
