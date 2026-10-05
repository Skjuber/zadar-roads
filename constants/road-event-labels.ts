import type { RoadEventType } from '@/types/road-event';

// Croatian display labels for RoadEventType, shared by the report form (input) and the event-details
// modal (output). Typed as Record<RoadEventType, string> so adding a union member fails to compile
// here until a label is provided — a missing label can't silently ship. Keys are the stored union
// values (unchanged); only the display text is Croatian.
export const ROAD_EVENT_TYPE_LABELS: Record<RoadEventType, string> = {
  construction: 'Gradilište',
  roadworks: 'Radovi',
  closure: 'Zatvoreno',
  accident: 'Nesreća',
  other: 'Ostalo',
};
