import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useThemeColor } from '@/hooks/use-theme-color';
import { uploadReportPhoto } from '@/lib/photo-storage';
import { newReportId } from '@/lib/road-events';
import type { RoadEventType } from '@/types/road-event';

export type ReportFormValues = {
  title: string;
  type: RoadEventType;
  description?: string;
  photoUrl?: string; // download URL, present only when a photo was uploaded
  photoSource?: 'camera' | 'library'; // how that photo was obtained (travels with photoUrl)
  reportId?: string; // id reserved for the photo path, so the doc is written at the same id
};

// Type options are derived from the RoadEventType union via a Record<Union, string> label map: a
// Record keyed by the union forces tsc to error if a member is missing, so display labels can't
// silently drift from types/road-event.ts. Only the display text is Croatian — the keys (the
// stored union values) are unchanged.
const TYPE_LABELS: Record<RoadEventType, string> = {
  construction: 'Gradilište',
  roadworks: 'Radovi',
  closure: 'Zatvoreno',
  accident: 'Nesreća',
  other: 'Ostalo',
};
const TYPE_OPTIONS = Object.keys(TYPE_LABELS) as RoadEventType[];

// Byte size of a local file URI, for the compression before/after log. Best-effort: reads the
// file into a blob just to measure it (dev logging only), so any failure returns null rather
// than throwing into the capture flow.
async function byteSize(uri: string): Promise<number | null> {
  try {
    const blob = await (await fetch(uri)).blob();
    return blob.size;
  } catch {
    return null;
  }
}

type Props = {
  visible: boolean;
  submitting: boolean;
  error: string | null;
  onSubmit: (values: ReportFormValues) => void;
  onClose: () => void; // dismiss — the parent keeps the draft pin in place
};

export function ReportForm({ visible, submitting, error, onSubmit, onClose }: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<RoadEventType>('construction');
  // Optional attached photo: local compressed URI (from camera or library) until submit uploads it.
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [photoSource, setPhotoSource] = useState<'camera' | 'library' | null>(null); // which button was used
  const [photoBusy, setPhotoBusy] = useState(false); // pick + compress in progress (either source)
  const [photoNote, setPhotoNote] = useState<string | null>(null); // permission/failure notice
  const [uploading, setUploading] = useState(false); // photo upload to Storage in progress
  const [uploadFailed, setUploadFailed] = useState(false); // last upload attempt failed → offer retry / skip

  const textColor = useThemeColor({}, 'text');
  const iconColor = useThemeColor({}, 'icon');
  const tintColor = useThemeColor({}, 'tint');
  const backgroundColor = useThemeColor({}, 'background');

  // `submitting` (from the parent) covers the Firestore write; `uploading` is our own photo-upload
  // phase that runs first. Both block re-entry and input edits.
  const busy = submitting || uploading;
  const canSubmit = title.trim().length > 0 && !busy;

  function submitValues(extra?: { photoUrl: string; reportId: string }) {
    onSubmit({
      title: title.trim(),
      type,
      description: description.trim() || undefined,
      photoUrl: extra?.photoUrl,
      photoSource: extra ? (photoSource ?? undefined) : undefined, // only with an uploaded photo
      reportId: extra?.reportId,
    });
  }

  // Orchestrates the correct order: upload the photo, get its URL, THEN let the parent create the
  // Firestore document (via onSubmit → submitDraftReport). Never the reverse, so a document never
  // points at a file that isn't there. No photo → submit straight through.
  async function handleSubmitPress() {
    if (!canSubmit) return;
    if (!photoUri) {
      submitValues();
      return;
    }
    setUploadFailed(false);
    setUploading(true);
    try {
      const reportId = newReportId(); // reserve the id so the doc and the photo folder match
      const photoUrl = await uploadReportPhoto(photoUri, reportId);
      submitValues({ photoUrl, reportId });
    } catch (e) {
      // Never silently drop the photo — surface it and let the user retry or submit without it.
      setUploadFailed(true);
      console.log('[photo] upload failed', String(e));
    } finally {
      setUploading(false);
    }
  }

  // One shared flow for BOTH photo sources: the permission call and picker launch branch on `source`;
  // everything after the picker returns — compress, size log, preview + source state — lives here once
  // (no duplication). A raw iPhone photo is 3–5 MB; it must be shrunk before it ever hits the network.
  async function pickPhoto(source: 'camera' | 'library') {
    setPhotoNote(null);
    const perm =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      // Optional feature — never block the report over a declined permission.
      setPhotoNote(
        source === 'camera'
          ? 'Pristup kameri nije odobren — fotografija nije obavezna.'
          : 'Pristup galeriji nije odobren — fotografija nije obavezna.',
      );
      return;
    }
    setPhotoBusy(true);
    try {
      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
          : await ImagePicker.launchImageLibraryAsync({ quality: 0.8 });
      if (result.canceled) return; // discriminated union: canceled === true ⇒ assets === null
      const asset = result.assets[0];
      // New (non-deprecated) expo-image-manipulator API: resize to max width 1280 (height omitted
      // keeps aspect ratio), then save as JPEG at compress 0.7.
      const rendered = await ImageManipulator.manipulate(asset.uri).resize({ width: 1280 }).renderAsync();
      const out = await rendered.saveAsync({ compress: 0.7, format: SaveFormat.JPEG });
      const before = asset.fileSize ?? (await byteSize(asset.uri));
      const after = await byteSize(out.uri);
      console.log(
        `[photo] ${source} ${before ?? '?'} → ${after ?? '?'} bytes  (${asset.width}×${asset.height} → ${out.width}×${out.height})`,
      );
      setPhotoUri(out.uri);
      setPhotoSource(source);
    } catch (e) {
      setPhotoNote(
        source === 'camera' ? 'Snimanje fotografije nije uspjelo.' : 'Odabir fotografije nije uspio.',
      );
      console.log('[photo]', source, 'failed', String(e));
    } finally {
      setPhotoBusy(false);
    }
  }

  function renderChips<T extends string>(
    options: T[],
    labels: Record<T, string>,
    selected: T,
    onSelect: (value: T) => void,
  ) {
    return (
      <View style={styles.chipRow}>
        {options.map((option) => {
          const active = option === selected;
          return (
            <Pressable
              key={option}
              onPress={() => onSelect(option)}
              disabled={submitting}
              style={[
                styles.chip,
                { borderColor: active ? tintColor : iconColor },
                active && { backgroundColor: tintColor },
              ]}>
              <ThemedText style={[styles.chipText, { color: active ? backgroundColor : textColor }]}>
                {labels[option]}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose} // Android hardware back
    >
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}>
        {/* Tap-outside dismiss — parent keeps the draft so the user can reposition + reopen. */}
        <Pressable style={styles.backdrop} onPress={onClose} />

        {/* Bottom-anchored card. maxHeight + inner ScrollView keeps every field reachable above
            the keyboard on small screens instead of clipping. */}
        <ThemedView style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.cardContent}>
            <ThemedText type="subtitle">Prijavi događaj na cesti</ThemedText>

            <ThemedText style={styles.label}>Naslov</ThemedText>
            <TextInput
              value={title}
              onChangeText={setTitle}
              editable={!submitting}
              autoFocus
              placeholder="npr. Ul. Ante Starčevića zatvorena"
              placeholderTextColor={iconColor}
              style={[styles.input, { color: textColor, borderColor: iconColor }]}
            />

            <ThemedText style={styles.label}>Opis</ThemedText>
            <TextInput
              value={description}
              onChangeText={setDescription}
              editable={!submitting}
              multiline
              numberOfLines={3}
              maxLength={300}
              textAlignVertical="top"
              placeholder="Što se događa? (nije obavezno)"
              placeholderTextColor={iconColor}
              style={[styles.input, styles.multiline, { color: textColor, borderColor: iconColor }]}
            />

            <ThemedText style={styles.label}>Vrsta</ThemedText>
            {renderChips(TYPE_OPTIONS, TYPE_LABELS, type, setType)}

            <ThemedText style={styles.label}>Fotografija</ThemedText>
            {photoUri ? (
              <View style={styles.photoRow}>
                <Image source={{ uri: photoUri }} style={styles.thumb} />
                <Pressable
                  onPress={() => {
                    setPhotoUri(null);
                    setPhotoSource(null);
                  }}
                  disabled={busy}
                  hitSlop={8}>
                  <ThemedText type="link">Ukloni fotografiju</ThemedText>
                </Pressable>
              </View>
            ) : photoBusy ? (
              <View style={styles.photoRow}>
                <ActivityIndicator />
                <ThemedText style={{ color: iconColor }}>Obrada…</ThemedText>
              </View>
            ) : (
              <View style={styles.photoButtonsRow}>
                <Pressable
                  onPress={() => pickPhoto('camera')}
                  disabled={busy}
                  style={[styles.photoButton, { borderColor: iconColor }]}>
                  <ThemedText style={{ color: tintColor }}>Snimi fotografiju</ThemedText>
                </Pressable>
                <Pressable
                  onPress={() => pickPhoto('library')}
                  disabled={busy}
                  style={[styles.photoButton, { borderColor: iconColor }]}>
                  <ThemedText style={{ color: tintColor }}>Odaberi iz galerije</ThemedText>
                </Pressable>
              </View>
            )}
            {photoNote && (
              <ThemedText style={[styles.note, { color: iconColor }]}>{photoNote}</ThemedText>
            )}

            {error && (
              <ThemedText style={[styles.error, { color: iconColor }]}>
                Slanje nije uspjelo: {error}
              </ThemedText>
            )}

            {/* Upload failed: never silently drop the photo — offer submit-without-photo here, while
                the main button below becomes "Pokušaj ponovno" (retry the upload). */}
            {uploadFailed && (
              <View style={styles.uploadFailedRow}>
                <ThemedText style={[styles.error, { color: iconColor }]}>
                  Slanje fotografije nije uspjelo.
                </ThemedText>
                <Pressable onPress={() => submitValues()} disabled={busy} hitSlop={8}>
                  <ThemedText type="link">Pošalji bez fotografije</ThemedText>
                </Pressable>
              </View>
            )}

            <View style={styles.actions}>
              {busy && <ActivityIndicator />}
              <Pressable onPress={onClose} disabled={busy} hitSlop={8}>
                <ThemedText type="link">Odustani</ThemedText>
              </Pressable>
              <Pressable onPress={handleSubmitPress} disabled={!canSubmit} hitSlop={8}>
                <ThemedText type="link" style={!canSubmit && styles.disabled}>
                  {uploading
                    ? 'Slanje fotografije…'
                    : submitting
                      ? 'Slanje…'
                      : uploadFailed
                        ? 'Pokušaj ponovno'
                        : 'Pošalji'}
                </ThemedText>
              </Pressable>
            </View>
          </ScrollView>
        </ThemedView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    justifyContent: 'flex-end', // bottom-anchored card; padding lifts it above the keyboard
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
    gap: 8,
  },
  label: {
    marginTop: 8,
    opacity: 0.8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  multiline: {
    minHeight: 72, // ~3 lines; keeps the card compact while allowing up to maxLength=300
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: {
    fontSize: 15,
    fontWeight: '600',
  },
  photoButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  photoButton: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  photoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  thumb: {
    width: 72,
    height: 72,
    borderRadius: 8,
  },
  note: {
    marginTop: 4,
    fontSize: 13,
  },
  error: {
    marginTop: 4,
  },
  uploadFailedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 24,
    marginTop: 16,
  },
  disabled: {
    opacity: 0.4,
  },
});
