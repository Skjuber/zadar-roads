import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ROAD_EVENT_TYPE_LABELS } from '@/constants/road-event-labels';
import { useThemeColor } from '@/hooks/use-theme-color';
import type { RoadEvent } from '@/types/road-event';

type Props = {
  event: RoadEvent | null; // null = closed
  onClose: () => void;
};

export function EventDetails({ event, onClose }: Props) {
  const iconColor = useThemeColor({}, 'icon');

  // Keep rendering the last event while the modal slides out, so the card doesn't flash empty on close.
  const [displayed, setDisplayed] = useState<RoadEvent | null>(event);
  const [photoStatus, setPhotoStatus] = useState<'loading' | 'loaded' | 'error'>('loading');

  useEffect(() => {
    if (event) setDisplayed(event);
  }, [event]);

  // Reset the photo state each time a different event opens.
  useEffect(() => {
    setPhotoStatus('loading');
  }, [event?.id]);

  // Provenance — always shown; the app's whole point. Bind `source` to a const first so the kind
  // narrowing survives into the link callback (property-access narrowing wouldn't).
  let provenance: ReactNode = null;
  if (displayed) {
    const source = displayed.source;
    if (source.kind === 'user') {
      provenance = <ThemedText style={styles.provenance}>Prijavio korisnik</ThemedText>;
    } else if (source.kind === 'ingested') {
      const { articleUrl, articleTitle } = source;
      provenance = (
        <View style={styles.provenanceBlock}>
          <ThemedText style={styles.provenance}>Pronađeno u lokalnim vijestima</ThemedText>
          <Pressable onPress={() => WebBrowser.openBrowserAsync(articleUrl)} hitSlop={8}>
            <ThemedText type="link">{articleTitle || 'Otvori članak'}</ThemedText>
          </Pressable>
        </View>
      );
    } else {
      provenance = (
        <ThemedText style={styles.provenance}>Službena obavijest — {source.provider}</ThemedText>
      );
    }
  }

  return (
    <Modal visible={event !== null} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.fill}>
        {/* Tap-outside to dismiss, same as the report form. */}
        <Pressable style={styles.backdrop} onPress={onClose} />

        <ThemedView style={styles.card}>
          {displayed && (
            <ScrollView contentContainerStyle={styles.cardContent}>
              <ThemedText type="subtitle">{displayed.title}</ThemedText>

              <View style={[styles.typeChip, { borderColor: iconColor }]}>
                <ThemedText style={styles.typeChipText}>
                  {ROAD_EVENT_TYPE_LABELS[displayed.type]}
                </ThemedText>
              </View>

              {displayed.description ? (
                <ThemedText style={styles.description}>{displayed.description}</ThemedText>
              ) : null}

              {displayed.photoUrl ? (
                <View style={styles.photoBox}>
                  <Image
                    source={{ uri: displayed.photoUrl }}
                    style={styles.photo}
                    contentFit="cover"
                    onLoadStart={() => setPhotoStatus('loading')}
                    onLoad={() => setPhotoStatus('loaded')}
                    onError={() => setPhotoStatus('error')}
                  />
                  {/* Fixed-height box: a broken URL shows a message here, never a blank gap. */}
                  {photoStatus !== 'loaded' && (
                    <View style={styles.photoOverlay}>
                      {photoStatus === 'loading' ? (
                        <ActivityIndicator />
                      ) : (
                        <ThemedText style={{ color: iconColor }}>Slika se ne može učitati.</ThemedText>
                      )}
                    </View>
                  )}
                </View>
              ) : null}

              {displayed.photoSource ? (
                <ThemedText style={[styles.meta, { color: iconColor }]}>
                  {displayed.photoSource === 'camera'
                    ? 'Fotografija snimljena u aplikaciji'
                    : 'Fotografija odabrana iz galerije'}
                </ThemedText>
              ) : null}

              {provenance}

              <View style={styles.actions}>
                <Pressable onPress={onClose} hitSlop={8}>
                  <ThemedText type="link">Zatvori</ThemedText>
                </Pressable>
              </View>
            </ScrollView>
          )}
        </ThemedView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    justifyContent: 'flex-end', // bottom-anchored card, matching the report form
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  card: {
    maxHeight: '90%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  cardContent: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    gap: 10,
  },
  typeChip: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  typeChipText: {
    fontSize: 14,
    fontWeight: '600',
  },
  description: {
    fontSize: 16,
    lineHeight: 22,
  },
  photoBox: {
    height: 220,
    borderRadius: 12,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 4,
  },
  photo: {
    width: '100%',
    height: '100%',
  },
  photoOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  meta: {
    fontSize: 13,
  },
  provenanceBlock: {
    gap: 2,
  },
  provenance: {
    fontSize: 15,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 8,
  },
});
