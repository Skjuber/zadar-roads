import { FirebaseError } from 'firebase/app';
import { Fragment, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import MapView, { Marker, Polyline, type LatLng, type LongPressEvent, type MarkerDragStartEndEvent } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EventDetails } from '@/components/event-details';
import { ReportForm, type ReportFormValues } from '@/components/report-form';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useThemeColor } from '@/hooks/use-theme-color';
import { useUserLocation } from '@/hooks/use-user-location';
import { submitDraftReport, subscribeToActiveRoadEvents } from '@/lib/road-events';
import type { RoadEvent } from '@/types/road-event';

// Zadar, Croatia. Deltas are tuned to frame the city on first load.
const ZADAR_REGION = {
  latitude: 44.1194,
  longitude: 15.2314,
  latitudeDelta: 0.06,
  longitudeDelta: 0.06,
};

// Max extra points a user can append after the start (keeps a report a report, not a survey).
const MAX_PATH_POINTS = 10;

export default function MapScreen() {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView>(null);
  const { status: locationStatus, position } = useUserLocation();
  const tintColor = useThemeColor({}, 'tint'); // color of the stretch line
  const [events, setEvents] = useState<RoadEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The event whose detail modal is open (null = closed). Set by tapping a marker.
  const [selected, setSelected] = useState<RoadEvent | null>(null);
  // Candidate location for a new user report, captured by long-pressing the map.
  // Independent of events/location state; the report form will read it.
  const [draft, setDraft] = useState<LatLng | null>(null);
  // Draft mode: 'start' → a long-press sets/moves the start; 'path' → each long-press APPENDS a
  // point to draftPath. The start is edited by DRAGGING its marker (path points are non-draggable —
  // that's the iOS bug we removed), so the way back to 'start' is removing all path points. User
  // reports only. The rendered/stored line is [draft, ...draftPath] — the start is never in draftPath.
  const [draftMode, setDraftMode] = useState<'start' | 'path'>('start');
  const [draftPath, setDraftPath] = useState<LatLng[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [formVisible, setFormVisible] = useState(false);

  // Long press is the deliberate "drop a pin here" gesture (Google Maps convention),
  // so a stray tap won't create a report. Verified on a physical iPhone: a long press on an
  // existing marker DOES fall through to the map and drop a draft pin — accepted deliberately.
  // One handler, one branch on the mode — the gesture wiring is unchanged. In 'start' mode this is
  // identical to before (setDraft); in 'path' mode the same long-press APPENDS a point (capped at
  // MAX_PATH_POINTS). Functional updater avoids a stale draftPath closure; at the cap it returns the
  // array unchanged (further presses ignored — the pill hint explains why, so it's not silent).
  const handleMapLongPress = (e: LongPressEvent) => {
    const coordinate = e.nativeEvent.coordinate;
    if (draftMode === 'path') {
      setDraftPath((prev) => (prev.length >= MAX_PATH_POINTS ? prev : [...prev, coordinate]));
    } else {
      setDraft(coordinate);
    }
  };
  const handleDraftDragEnd = (e: MarkerDragStartEndEvent) => setDraft(e.nativeEvent.coordinate);

  // Remove the last appended point; when none remain, drop back to 'start' mode.
  const removeLastPathPoint = () => {
    const next = draftPath.slice(0, -1);
    setDraftPath(next);
    if (next.length === 0) setDraftMode('start');
  };

  const handleSubmit = async (values: ReportFormValues) => {
    if (!draft) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await submitDraftReport(draft, values, draftPath.length ? draftPath : undefined);
      setDraft(null);
      setDraftPath([]);
      setDraftMode('start');
      setFormVisible(false); // close only on success; on failure the form stays open with values intact
      // No refetch: the report is written `pending`, and once the map filters to
      // status=='active' it shouldn't appear here anyway. Just confirm the write.
      setConfirmation('Report submitted — pending review');
    } catch (err) {
      // Surface the raw failure — especially Firestore's `permission-denied` code —
      // instead of failing silently, so a rejected document shape is visible on screen.
      const code = err instanceof FirebaseError ? err.code : null;
      setSubmitError(code ?? (err instanceof Error ? err.message : 'Submit failed'));
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    // Live subscription: the first callback provides the initial data (replacing the old
    // one-time fetch) and every later change (e.g. an approval flipping status→active)
    // pushes a fresh snapshot with no reload. Returning `unsubscribe` as the cleanup means
    // React calls it on unmount; Firestore fires no callbacks after unsubscribe, so — unlike
    // the awaited fetch — there's no setState-after-unmount risk and no `active` guard needed.
    const unsubscribe = subscribeToActiveRoadEvents(
      (data) => {
        setEvents(data);
        setError(null);
        setLoading(false); // first callback replaces "fetch resolved"
      },
      () => {
        setError('Couldn’t load road events.');
        setLoading(false);
      },
    );
    return unsubscribe;
  }, []);

  // Recenter once onto the user when the first fix arrives (no force-follow).
  useEffect(() => {
    if (position) {
      mapRef.current?.animateToRegion(
        {
          latitude: position.latitude,
          longitude: position.longitude,
          latitudeDelta: 0.02,
          longitudeDelta: 0.02,
        },
        800,
      );
    }
  }, [position]);

  // Auto-dismiss the submit confirmation after a few seconds (also clearable by tapping).
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(null), 4000);
    return () => clearTimeout(timer);
  }, [confirmation]);

  // Apple Maps (iOS) doesn't repaint a marker added after the map has settled — an event
  // that arrives via the live listener (e.g. an approval flipping status→active) lands in
  // state but only draws on the next viewport change. Force a redraw when `events` changes:
  //  - defer via setTimeout so the native annotation is added before we move the camera,
  //  - move by a supra-pixel delta over a real duration so it registers as a viewport change,
  //  - then animate back so the map ends where it started.
  // Skip the first non-empty emission: those markers paint fine as part of the map's first
  // layout, so nudging them is a redundant wobble on every launch. Empty snapshots don't
  // consume the guard (a cold start with zero active events still isn't nudged).
  const didInitialEvents = useRef(false);
  useEffect(() => {
    if (events.length === 0) return;
    if (!didInitialEvents.current) {
      didInitialEvents.current = true;
      return;
    }
    const map = mapRef.current;
    if (!map) return;

    let restoreTimer: ReturnType<typeof setTimeout>;
    const nudgeTimer = setTimeout(() => {
      map
        .getCamera()
        .then((camera) => {
          map.animateCamera(
            { center: { latitude: camera.center.latitude + 0.0005, longitude: camera.center.longitude } },
            { duration: 200 },
          );
          // Known limitation (cleanup commit): if the user is mid-pan when this fires, the
          // restore yanks the map back to the pre-nudge camera. Rare; not guarded yet.
          restoreTimer = setTimeout(() => {
            mapRef.current?.animateCamera(camera, { duration: 200 });
          }, 260);
        })
        .catch(() => {
          // getCamera can reject if the map isn't ready yet; the next change will retry.
        });
    }, 60);

    return () => {
      clearTimeout(nudgeTimer);
      clearTimeout(restoreTimer);
    };
  }, [events]);

  const showBanner = loading || error !== null || events.length === 0;

  // Stack the Cancel pill above the "Location off" bottom pill when both show, so they
  // never overlap; otherwise it sits at the normal bottom position. The top status pill
  // lives at the top edge, so there's no collision there either.
  const cancelBottom = insets.bottom + 16 + (locationStatus === 'denied' ? 56 : 0);
  // Transient notice row (submit error OR confirmation — mutually exclusive) sits one
  // row above the draft pill so it never overlaps the draft, denied, or top pills.
  const noticeBottom = cancelBottom + 56;

  return (
    <ThemedView style={styles.container}>
      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={ZADAR_REGION}
        showsUserLocation={locationStatus === 'granted'}
        onLongPress={handleMapLongPress}>
        {events.map((event) => {
          const start = { latitude: event.latitude, longitude: event.longitude };
          return (
            // No title/description on the markers → no native callout; tapping opens the detail modal
            // instead (onPress). Line + purple path pins when the event has a path (mirrors the draft).
            <Fragment key={event.id}>
              <Marker coordinate={start} onPress={() => setSelected(event)} />
              {event.path && event.path.length > 0 && (
                <Polyline
                  key={`${event.id}-line`}
                  coordinates={[start, ...event.path]}
                  strokeColor={tintColor}
                  strokeWidth={4}
                />
              )}
              {event.path?.map((point, i) => (
                <Marker
                  key={`${event.id}-path-${i}`}
                  coordinate={point}
                  pinColor="#8E24AA"
                  onPress={() => setSelected(event)}
                />
              ))}
            </Fragment>
          );
        })}
        {draft && (
          <Marker
            coordinate={draft}
            pinColor="orange"
            title="New report"
            draggable
            onDragEnd={handleDraftDragEnd}
          />
        )}
        {/* Path points: NON-draggable purple markers (draggable was the exact prop that failed on
            iOS — deliberately absent) at each long-pressed point, plus the line [draft, ...path]. */}
        {draft && draftPath.length > 0 && (
          <>
            <Polyline coordinates={[draft, ...draftPath]} strokeColor={tintColor} strokeWidth={4} />
            {draftPath.map((point, i) => (
              <Marker key={`draft-path-${i}`} coordinate={point} pinColor="#8E24AA" title="Točka" />
            ))}
          </>
        )}
      </MapView>

      {showBanner && (
        <ThemedView style={[styles.banner, { top: insets.top + 8 }]}>
          {loading && <ActivityIndicator />}
          <ThemedText type="defaultSemiBold">
            {loading ? 'Loading road events…' : (error ?? 'No road events yet')}
          </ThemedText>
        </ThemedView>
      )}

      {locationStatus === 'denied' && (
        <ThemedView style={[styles.banner, { bottom: insets.bottom + 16 }]}>
          <ThemedText type="defaultSemiBold">
            Location off — enable it in Settings to see your position
          </ThemedText>
        </ThemedView>
      )}

      {submitError && (
        <ThemedView style={[styles.banner, { bottom: noticeBottom }]}>
          <ThemedText type="defaultSemiBold">Submit failed: {submitError}</ThemedText>
        </ThemedView>
      )}

      {confirmation && (
        <ThemedView style={[styles.banner, { bottom: noticeBottom }]}>
          <Pressable onPress={() => setConfirmation(null)} hitSlop={8}>
            <ThemedText type="defaultSemiBold">{confirmation}</ThemedText>
          </Pressable>
        </ThemedView>
      )}

      {draft && (
        <ThemedView style={[styles.banner, styles.draftPill, { bottom: cancelBottom }]}>
          {/* Hint always tells the user what the next long-press will do, with progress in path mode. */}
          <ThemedText type="defaultSemiBold" style={styles.draftHint}>
            {draftMode === 'path'
              ? draftPath.length >= MAX_PATH_POINTS
                ? `Dostignut maksimum (${MAX_PATH_POINTS}/${MAX_PATH_POINTS})`
                : `Dugo pritisni za sljedeću točku (${draftPath.length}/${MAX_PATH_POINTS})`
              : 'Dugo pritisni za početak'}
          </ThemedText>
          <View style={styles.draftButtons}>
            {submitting && <ActivityIndicator />}
            {draftMode === 'path' ? (
              <Pressable onPress={removeLastPathPoint} disabled={submitting} hitSlop={8}>
                <ThemedText type="link">Ukloni zadnju točku</ThemedText>
              </Pressable>
            ) : (
              <Pressable onPress={() => setDraftMode('path')} disabled={submitting} hitSlop={8}>
                <ThemedText type="link">Dodaj točku</ThemedText>
              </Pressable>
            )}
            <Pressable
              onPress={() => {
                setSubmitError(null);
                setFormVisible(true);
              }}
              disabled={submitting}
              hitSlop={8}>
              <ThemedText type="link">Nastavi</ThemedText>
            </Pressable>
            <Pressable
              onPress={() => {
                setDraft(null);
                setDraftPath([]);
                setDraftMode('start');
                setSubmitError(null);
                setFormVisible(false);
              }}
              disabled={submitting}
              hitSlop={8}>
              <ThemedText type="link">Odustani</ThemedText>
            </Pressable>
          </View>
        </ThemedView>
      )}

      <ReportForm
        visible={formVisible}
        submitting={submitting}
        error={submitError}
        onSubmit={handleSubmit}
        onClose={() => setFormVisible(false)}
      />

      <EventDetails event={selected} onClose={() => setSelected(null)} />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  map: {
    flex: 1,
  },
  banner: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  // Draft pill is two rows (hint above, buttons below) — overrides the banner's row layout.
  draftPill: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
    maxWidth: '92%',
    borderRadius: 20, // softer than the 999 pill since it's now a multi-line card
  },
  draftHint: {
    textAlign: 'center',
  },
  draftButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
});
