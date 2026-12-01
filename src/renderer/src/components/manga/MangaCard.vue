<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Pencil, Trash2, Star, Info, Bookmark, FileText, BellOff } from 'lucide-vue-next'
import type { Manga } from '../../types/index'
import ChapterInput from './ChapterInput.vue'
import NewChapterBadge from './NewChapterBadge.vue'
import { useMangaStore } from '../../stores/manga.store'
import { useReaderStore } from '../../stores/reader.store'
import { useSettingsStore } from '../../stores/settings.store'
import { buildChapterUrl } from '../../composables/useChapterUrl'
import { coverUrlFor, onCoverError } from '../../composables/useCoverUrl'
import { isMobile } from '../../composables/usePlatform'
import { Browser } from '@capacitor/browser'
import { openInReader } from '../../services/mobile/reader.service'
import { ReaderWebView } from '../../services/mobile/reader.plugin'
import { setReadingSession, clearReadingSession } from '../../composables/useReadingSession'
import {
  areTagListsEqual,
  fetchLinkedMangaDetails,
  mergeTagLists
} from '../../services/manga-details.service'

const props = defineProps<{ manga: Manga }>()
const coverUrl = computed(() => coverUrlFor(props.manga))
const emit = defineEmits<{ edit: [manga: Manga] }>()

const { t } = useI18n()
const mangaStore = useMangaStore()
const readerStore = useReaderStore()
const settingsStore = useSettingsStore()

const showNote = ref(false)

async function toggleBookmark(): Promise<void> {
  if (props.manga.bookmarkedChapter != null) {
    await mangaStore.update(props.manga.id, { bookmarkedChapter: undefined })
  } else {
    await mangaStore.update(props.manga.id, { bookmarkedChapter: props.manga.currentChapter })
  }
}

async function saveNote(e: Event): Promise<void> {
  const value = (e.target as HTMLTextAreaElement).value.trim()
  await mangaStore.update(props.manga.id, { note: value || undefined })
}

async function onChapterChange(chapter: number): Promise<void> {
  await mangaStore.setChapter(props.manga.id, chapter)
}

async function openUrl(url: string, trackFromChapter?: number): Promise<void> {
  if (isMobile) {
    // Die Lese-Session bleibt als Netz fuer den Fall, dass die App abgeschossen
    // wird, bevor der Reader ein Kapitel melden konnte.
    if (trackFromChapter !== undefined) {
      await setReadingSession({ mangaId: props.manga.id, title: props.manga.title, chapter: trackFromChapter })
    }
    try {
      await openInReader(url, props.manga.id, {
        getManga: (id) => mangaStore.items.find((m) => m.id === id),
        onChapterDetected: (id, chapter) => mangaStore.setChapter(id, chapter),
        onScrollPosition: (id, position) => mangaStore.update(id, { scrollPosition: position }),
        onTemplateFixed: (id, patch) => mangaStore.update(id, patch),
        getHiddenSelectors: (domain) => settingsStore.hiddenElements?.[domain] ?? [],
        buildLabels: (percent) => ({
          jump: t('reader.scrollRestoreHint', { percent }),
          dismiss: t('reader.scrollRestoreNo')
        }),
        guardMode: settingsStore.domainGuardMode,
        allowedDomains: settingsStore.domainWhitelist,
        blockedDomains: settingsStore.domainBlocklist,
        buildGuardLabels: (targetDomain, originDomain) => ({
          title: t('reader.domainGuard.title'),
          message: t('reader.domainGuard.message', { domain: targetDomain }),
          from: t('reader.domainGuard.from', { domain: originDomain }),
          yes: t('reader.domainGuard.yes'),
          yesAlways: t('reader.domainGuard.yesAlways'),
          no: t('reader.domainGuard.no'),
          noBlock: t('reader.domainGuard.noBlock')
        }),
        onGuardDecision: async (domain, decision) => {
          // Landet in denselben Listen wie auf dem Desktop — und weil beide in
          // AppSettings stehen, gilt die Entscheidung nach dem Sync dort ebenfalls.
          if (decision === 'allow_always') {
            if (settingsStore.domainWhitelist.includes(domain)) return
            await settingsStore.save({
              domainWhitelist: [...settingsStore.domainWhitelist, domain]
            })
          } else {
            if (settingsStore.domainBlocklist.includes(domain)) return
            await settingsStore.save({
              domainBlocklist: [...settingsStore.domainBlocklist, domain]
            })
          }
          // Das Plugin haelt eigene Kopien der Listen — nachziehen, damit die
          // Entscheidung sofort und nicht erst beim naechsten Oeffnen greift.
          await ReaderWebView.updateGuardLists({
            guardMode: settingsStore.domainGuardMode,
            allowedDomains: settingsStore.domainWhitelist,
            blockedDomains: settingsStore.domainBlocklist
          }).catch(() => {})
        }
      })
      return
    } catch (error) {
      // Plugin fehlt (z. B. alte APK) — auf den Systembrowser zurueckfallen,
      // dann greift wieder der manuelle Kapitel-Dialog.
      console.error('In-App-Reader nicht verfuegbar, nutze Systembrowser:', error)
    }
    if (trackFromChapter !== undefined) {
      const listener = await Browser.addListener('browserFinished', async () => {
        await listener.remove()
        markReadChapter.value = trackFromChapter
        showMarkReadDialog.value = true
      })
    }
    await Browser.open({ url, presentationStyle: 'fullscreen' })
  } else {
    await readerStore.open(props.manga.id, url)
  }
}

/** Immer vom aktuellen Kapitel starten — nie springen. */
function chapterToRead(): number {
  return props.manga.currentChapter
}

async function onRead(): Promise<void> {
  const behavior = settingsStore.readBehavior
  const chapter = chapterToRead()
  if (behavior === 'main') {
    await openUrl(props.manga.mainUrl)
  } else if (behavior === 'chapter') {
    const url = buildChapterUrl(props.manga.chapterUrlTemplate, chapter)
    await openUrl(url, chapter)
  } else {
    // ask — show inline dialog
    const url = buildChapterUrl(props.manga.chapterUrlTemplate, chapter)
    showReadChoiceDialog.value = true
    pendingChapterUrl.value = url
    pendingChapter.value = chapter
  }
}

import type { MangaStatus } from '../../types/index'
const showReadChoiceDialog = ref(false)
const pendingChapterUrl = ref('')
const pendingChapter = ref(0)

// Nach-dem-Lesen-Dialog (Mobile)
const titleExpanded = ref(false)
const showMarkReadDialog = ref(false)
const markReadChapter = ref(0)

async function confirmMarkRead(): Promise<void> {
  showMarkReadDialog.value = false
  await clearReadingSession()
  if (markReadChapter.value > props.manga.currentChapter) {
    await mangaStore.setChapter(props.manga.id, markReadChapter.value)
  }
}

async function cancelMarkRead(): Promise<void> {
  showMarkReadDialog.value = false
  await clearReadingSession()
}

// Status quick-change
const showStatusPicker = ref(false)
let backdropDown: boolean = false

function onBackdropMouseDown(event: MouseEvent): void {
  backdropDown = event.target === event.currentTarget
}
const statusBadgeRef = ref<HTMLElement | null>(null)
const pickerStyle = ref<Record<string, string>>({})

const statuses: { value: MangaStatus; label: string }[] = [
  { value: 'reading', label: 'tabs.reading' },
  { value: 'plan_to_read', label: 'tabs.plan_to_read' },
  { value: 'hiatus', label: 'tabs.hiatus' },
  { value: 'completed', label: 'tabs.completed' },
  { value: 'rereading', label: 'tabs.rereading' }
]

function toggleStatusPicker(): void {
  if (!showStatusPicker.value && statusBadgeRef.value) {
    const rect = statusBadgeRef.value.getBoundingClientRect()
    const pickerWidth = 140
    const clampedLeft = Math.min(rect.left, window.innerWidth - pickerWidth - 8)
    pickerStyle.value = {
      position: 'fixed',
      bottom: `${window.innerHeight - rect.top + 4}px`,
      left: `${Math.max(8, clampedLeft)}px`,
      zIndex: '9999'
    }
  }
  showStatusPicker.value = !showStatusPicker.value
}

async function changeStatus(s: MangaStatus): Promise<void> {
  showStatusPicker.value = false
  await mangaStore.setStatus(props.manga.id, s)
}

function handleOutsideClick(e: MouseEvent): void {
  const t = e.target as Element
  if (!t.closest('.status-badge-btn') && !t.closest('.status-picker-floating')) {
    showStatusPicker.value = false
  }
}

// Info modal
const showInfoModal = ref(false)
const infoLoading = ref(false)
type InfoData = {
  description: string
  status: string | null
  type: string | null
  latestChapter: number | null
  tags: string[]
  authors: string[]
  year: number | null
  demographic: string | null
  sources: string[]
}
const infoData = ref<InfoData | null>(null)
const displayTags = computed(() => mergeTagLists(infoData.value?.tags, props.manga.tags))

function pubStatusLabel(status: string): string {
  const known = ['ongoing', 'completed', 'hiatus', 'cancelled']
  return known.includes(status) ? t(`manga.pubStatus.${status}`) : status
}

async function openInfo(): Promise<void> {
  showInfoModal.value = true
  infoLoading.value = true
  infoData.value = props.manga.tags?.length
    ? {
      description: '',
      status: null,
      type: null,
      latestChapter: null,
      tags: mergeTagLists(props.manga.tags),
      authors: [],
      year: null,
      demographic: null,
      sources: []
    }
    : null
  try {
    const details = await fetchLinkedMangaDetails(props.manga)
    if (!details) return

    const tags = mergeTagLists(details.tags, props.manga.tags)
    infoData.value = {
      ...details,
      tags
    }

    if (!areTagListsEqual(props.manga.tags, tags)) {
      await mangaStore.update(props.manga.id, { tags })
    }
  } finally {
    infoLoading.value = false
  }
}

watch(showStatusPicker, (v) => {
  if (v) document.addEventListener('click', handleOutsideClick)
  else document.removeEventListener('click', handleOutsideClick)
})

// Karte kann mit offenem Status-Picker unmounten (Filter/Sync) → Listener aufräumen
onUnmounted(() => {
  document.removeEventListener('click', handleOutsideClick)
})

async function openMain(): Promise<void> {
  showReadChoiceDialog.value = false
  await openUrl(props.manga.mainUrl)
}

async function openChapter(): Promise<void> {
  showReadChoiceDialog.value = false
  if (pendingChapter.value > props.manga.currentChapter) {
    await mangaStore.setChapter(props.manga.id, pendingChapter.value)
  }
  await openUrl(pendingChapterUrl.value)
}
</script>

<template>
  <div
    class="manga-card"
    :class="{ 'has-new': manga.hasNewChapter }"
  >
    <!-- Card inner: two-column when cover present -->
    <div class="card-inner" :class="{ 'has-cover': coverUrl }">
      <!-- Cover panel (left column) -->
      <div v-if="coverUrl" class="cover-panel">
        <img :key="coverUrl" :src="coverUrl" :alt="manga.title" loading="lazy" @error="onCoverError" />
      </div>

      <!-- Content column -->
      <div class="card-content">
        <!-- Title row -->
        <div class="flex items-start justify-between gap-1 mb-0.5">
          <p
            class="text-sm font-semibold card-title"
            :class="{ 'title-expand-enabled': settingsStore.titleExpand, expanded: titleExpanded && settingsStore.titleExpand }"
            style="color: hsl(var(--foreground))"
            @click.stop="settingsStore.titleExpand && (titleExpanded = !titleExpanded)"
          >{{ manga.title }}</p>
          <NewChapterBadge v-if="manga.hasNewChapter" />
        </div>
        <div class="flex items-center gap-1.5 mb-2">
          <span class="text-xs" style="color: hsl(var(--muted-foreground))">{{ t('manga.chapterAbbrev') }} </span>
          <ChapterInput :model-value="manga.currentChapter" @update:model-value="onChapterChange" />
        </div>

        <!-- Status badge + Info -->
        <div class="status-wrapper mb-2">
          <button ref="statusBadgeRef" class="status-badge status-badge-btn" @click.stop="toggleStatusPicker">
            {{ t('tabs.' + manga.status) }}
          </button>
          <button
            v-if="manga.mangaDexId || manga.comickHid"
            class="info-icon-btn"
            :title="t('manga.infoTooltip')"
            @click.stop="openInfo"
          >
            <Info :size="12" />
          </button>
          <span v-if="manga.muteNotifications" class="mute-indicator" :title="t('manga.muted')">
            <BellOff :size="12" />
          </span>
        </div>

        <!-- Action buttons -->
        <div class="flex items-center gap-1 mt-auto">
          <button class="card-btn primary" :title="t('manga.read')" @click="onRead">
            <BookOpen :size="14" />
          </button>
          <button class="card-btn" :title="t('manga.info')" @click="emit('edit', manga)">
            <Pencil :size="14" />
          </button>
          <button
            class="card-btn"
            :class="{ focus: manga.isFocused }"
            :title="manga.isFocused ? t('manga.unfocus') : t('manga.focus')"
            @click="mangaStore.toggleFocus(manga.id)"
          >
            <Star :size="14" :fill="manga.isFocused ? 'currentColor' : 'none'" />
          </button>
          <button class="card-btn danger" :title="t('manga.delete')" @click="mangaStore.remove(manga.id)">
            <Trash2 :size="14" />
          </button>
        </div>

        <!-- Bookmark -->
        <div class="skill-row bookmark-row" @click.stop>
          <button
            class="skill-icon-btn"
            :class="{ 'bookmark-active': manga.bookmarkedChapter != null }"
            :title="t('manga.bookmarkTooltip')"
            @click.stop="toggleBookmark"
          >
            <Bookmark :size="12" :fill="manga.bookmarkedChapter != null ? 'currentColor' : 'none'" />
          </button>
          <span v-if="manga.bookmarkedChapter != null" class="bookmark-chip">
            Kap. {{ manga.bookmarkedChapter }}
          </span>
          <span v-else class="skill-hint">Kein Lesezeichen</span>
        </div>

        <!-- Note -->
        <div class="skill-row note-row" @click.stop>
          <button class="skill-icon-btn note-toggle" @click.stop="showNote = !showNote">
            <FileText :size="12" />
            <span>{{ manga.note ? t('manga.note') : t('manga.addNote') }}</span>
          </button>
          <textarea
            v-if="showNote"
            class="note-textarea"
            :value="manga.note ?? ''"
            :placeholder="t('manga.notePlaceholder')"
            rows="2"
            @blur="saveNote"
            @click.stop
          />
        </div>
      </div>
    </div>

    <!-- Status picker (teleported to body to avoid clip) -->
    <Teleport to="body">
      <div v-if="showStatusPicker" class="status-picker-floating" :style="pickerStyle" @click.stop>
        <button
          v-for="s in statuses"
          :key="s.value"
          class="status-picker-option"
          :class="{ active: manga.status === s.value }"
          @click="changeStatus(s.value)"
        >
          {{ t(s.label) }}
        </button>
      </div>
    </Teleport>

    <!-- Mark-as-read Dialog (Mobile, nach Schließen des Browsers) -->
    <Teleport to="body">
      <div v-if="showMarkReadDialog" class="modal-backdrop" @mousedown="onBackdropMouseDown" @click.self="backdropDown && cancelMarkRead()">
        <div class="modal-box">
          <p class="text-sm font-medium mb-1" style="color: hsl(var(--foreground))">
            {{ t('manga.markReadTitle') }}
          </p>
          <p class="text-xs mb-4 truncate" style="color: hsl(var(--muted-foreground))">{{ manga.title }}</p>
          <div class="flex items-center justify-center gap-3 mb-4">
            <button class="chapter-adj-btn" @click="markReadChapter = Math.max(1, markReadChapter - 1)">−</button>
            <span class="text-lg font-semibold" style="color: hsl(var(--foreground)); min-width: 48px; text-align: center">{{ markReadChapter }}</span>
            <button class="chapter-adj-btn" @click="markReadChapter++">+</button>
          </div>
          <button class="btn-primary w-full" @click="confirmMarkRead">{{ t('manga.save') }}</button>
          <button class="btn-ghost w-full mt-2" @click="cancelMarkRead">{{ t('manga.cancel') }}</button>
        </div>
      </div>
    </Teleport>

    <!-- Info Modal -->
    <Teleport to="body">
      <div v-if="showInfoModal" class="modal-backdrop" @mousedown="onBackdropMouseDown" @click.self="backdropDown && (showInfoModal = false)">
        <div class="modal-box info-modal-box">
          <div class="info-header">
            <img
              v-if="coverUrl"
              :key="coverUrl"
              class="info-cover"
              :src="coverUrl"
              :alt="manga.title"
              @error="onCoverError"
            />
            <div class="info-header-text">
              <p class="info-title">{{ manga.title }}</p>
              <div v-if="infoData" class="info-badges">
                <span v-if="infoData.type" class="info-badge">{{ infoData.type }}</span>
                <span v-if="infoData.status" class="info-badge" :class="'pub-' + infoData.status">
                  {{ pubStatusLabel(infoData.status) }}
                </span>
                <span v-if="infoData.latestChapter != null" class="info-badge">{{ t('manga.chapterAbbrev') }} {{ infoData.latestChapter }}</span>
                <span v-if="infoData.year" class="info-badge">{{ infoData.year }}</span>
                <span v-if="infoData.demographic" class="info-badge">{{ infoData.demographic }}</span>
              </div>
              <p v-if="infoData?.authors?.length" class="info-authors">{{ infoData.authors.join(' · ') }}</p>
            </div>
          </div>
          <p v-if="infoLoading" class="info-loading-text">{{ t('manga.infoLoading') }}</p>
          <p v-else-if="!infoData" class="info-loading-text">{{ t('manga.infoNoData') }}</p>
          <div v-if="infoData?.description" class="info-desc">{{ infoData.description }}</div>
          <p v-if="displayTags.length" class="info-genres-label">{{ t('manga.tags') }}</p>
          <div v-if="displayTags.length" class="info-tags">
            <span v-for="tag in displayTags" :key="tag" class="info-tag">{{ tag }}</span>
          </div>
          <p v-if="infoData?.sources?.length" class="info-sources">{{ infoData.sources.join(' · ') }}</p>
          <button class="btn-ghost w-full mt-3" @click="showInfoModal = false">{{ t('manga.close') }}</button>
        </div>
      </div>
    </Teleport>

    <!-- Read Choice Dialog -->
    <Teleport to="body">
      <div v-if="showReadChoiceDialog" class="modal-backdrop" @mousedown="onBackdropMouseDown" @click.self="backdropDown && (showReadChoiceDialog = false)">
        <div class="modal-box">
          <p class="text-sm font-medium mb-4" style="color: hsl(var(--foreground))">
            {{ t('reader.chooseWhat') }}
          </p>
          <p class="text-xs mb-4 truncate" style="color: hsl(var(--muted-foreground))">{{ manga.title }}</p>
          <div class="flex gap-2">
            <button class="btn-primary flex-1" @click="openMain">{{ t('reader.openMain') }}</button>
            <button class="btn-secondary flex-1" @click="openChapter">{{ t('reader.openChapter') }}</button>
          </div>
          <button class="btn-ghost w-full mt-2" @click="showReadChoiceDialog = false">{{ t('manga.cancel') }}</button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.manga-card {
  /* Gleiche Begruendung wie bei .drag-item: die Karte darf ihre Spalte nicht
     ueber den 1fr-Anteil hinaus aufdehnen. Kein overflow: hidden hier — das
     wuerde die Dialoge und Auswahlfelder der Karte abschneiden. */
  min-width: 0;
  padding: 12px;
  border-radius: 8px;
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  transition: border-color 0.15s, box-shadow 0.15s;
}
.manga-card:hover {
  border-color: hsl(var(--border) / 0.8);
  box-shadow: 0 2px 8px hsl(0 0% 0% / 0.3);
}
.manga-card.has-new {
  border-color: hsl(var(--primary) / 0.4);
}
.card-inner {
  display: flex;
  flex-direction: column;
}
.card-inner.has-cover {
  flex-direction: row;
  gap: 10px;
}
.cover-panel {
  flex-shrink: 0;
  width: 72px;
  border-radius: 5px;
  overflow: hidden;
  background: hsl(var(--secondary));
  align-self: stretch;
}
.cover-panel img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.card-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.card-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
  min-width: 0;
  flex: 1;
}
.card-title.title-expand-enabled:hover,
.card-title.expanded {
  white-space: normal;
  word-break: break-word;
  overflow: visible;
  text-overflow: unset;
  cursor: pointer;
}
.card-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: hsl(var(--muted-foreground));
  background: hsl(var(--secondary));
  border: none;
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.card-btn:hover {
  background: hsl(var(--accent));
  color: hsl(var(--foreground));
}
.card-btn.primary:hover {
  background: hsl(var(--primary) / 0.2);
  color: hsl(var(--primary));
}
.card-btn.danger:hover {
  background: hsl(var(--destructive) / 0.3);
  color: hsl(0 70% 70%);
}
.card-btn.focus {
  color: hsl(43 96% 56%);
}
.card-btn.focus:hover {
  background: hsl(43 96% 56% / 0.15);
  color: hsl(43 96% 50%);
}
@media (pointer: coarse) {
  .card-btn {
    min-width: 36px;
    min-height: 36px;
  }
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: hsl(0 0% 0% / 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.modal-box {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
  padding: 20px;
  width: min(300px, 92vw);
}
.btn-primary {
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
  border: none;
  cursor: pointer;
}
.btn-secondary {
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  background: hsl(var(--secondary));
  color: hsl(var(--foreground));
  border: 1px solid hsl(var(--border));
  cursor: pointer;
}
.btn-ghost {
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 13px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  border: none;
  cursor: pointer;
}
.chapter-adj-btn {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  font-size: 20px;
  font-weight: 500;
  background: hsl(var(--secondary));
  color: hsl(var(--foreground));
  border: 1px solid hsl(var(--border));
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.chapter-adj-btn:active {
  background: hsl(var(--accent));
}
.status-wrapper {
  display: flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
}
.info-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  background: transparent;
  border: none;
  cursor: pointer;
  color: hsl(var(--muted-foreground));
  padding: 0;
  flex-shrink: 0;
}
.info-icon-btn:hover {
  color: hsl(var(--foreground));
}
.mute-indicator {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  color: hsl(var(--muted-foreground) / 0.7);
  flex-shrink: 0;
}
@media (pointer: coarse) {
  .info-icon-btn {
    min-width: 36px;
    min-height: 36px;
  }
}
.info-modal-box {
  width: min(600px, 92vw);
  max-height: calc(88vh - env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px;
}
.info-header {
  display: flex;
  gap: 16px;
  margin-bottom: 16px;
  flex-shrink: 0;
}
.info-cover {
  width: 110px;
  height: 154px;
  object-fit: cover;
  border-radius: 7px;
  flex-shrink: 0;
  box-shadow: 0 4px 12px hsl(0 0% 0% / 0.4);
}
@media (max-width: 400px) {
  .info-modal-box {
    padding: 16px;
  }
  .info-cover {
    width: 80px;
    height: 112px;
  }
}
.info-header-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 8px;
}
.info-title {
  font-size: 17px;
  font-weight: 700;
  color: hsl(var(--foreground));
  line-height: 1.35;
}
.info-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.info-badge {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 5px;
  background: hsl(var(--secondary));
  color: hsl(var(--muted-foreground));
  border: 1px solid hsl(var(--border));
  font-weight: 500;
}
.info-badge.pub-ongoing   { background: hsl(142 50% 18%); color: hsl(142 70% 60%); border-color: hsl(142 40% 28%); }
.info-badge.pub-completed { background: hsl(210 50% 18%); color: hsl(210 70% 60%); border-color: hsl(210 40% 28%); }
.info-badge.pub-hiatus    { background: hsl(43 50% 18%);  color: hsl(43 80% 55%);  border-color: hsl(43 40% 28%); }
.info-badge.pub-cancelled { background: hsl(0 50% 18%);   color: hsl(0 70% 60%);   border-color: hsl(0 40% 28%); }
.info-loading-text {
  font-size: 13px;
  color: hsl(var(--muted-foreground));
  text-align: center;
  padding: 16px 0;
}
.info-desc {
  font-size: 13px;
  color: hsl(var(--muted-foreground));
  line-height: 1.6;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  padding-right: 4px;
  margin-bottom: 12px;
}
.info-genres-label {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: hsl(var(--muted-foreground) / 0.7);
  margin-bottom: 6px;
}
.info-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  flex-shrink: 0;
  margin-bottom: 4px;
}
.info-tag {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 5px;
  background: hsl(var(--primary) / 0.1);
  color: hsl(var(--primary));
  border: 1px solid hsl(var(--primary) / 0.2);
}
.info-authors {
  font-size: 12px;
  color: hsl(var(--muted-foreground));
  margin-top: 2px;
  line-height: 1.4;
}
.info-sources {
  font-size: 10px;
  color: hsl(var(--muted-foreground) / 0.5);
  text-align: right;
  margin-top: 8px;
  flex-shrink: 0;
}
.skill-row {
  margin-top: 5px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.skill-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  cursor: pointer;
  color: hsl(var(--muted-foreground));
  font-size: 10px;
  padding: 0;
  line-height: 1;
}
.skill-icon-btn:hover { color: hsl(var(--foreground)); }
.bookmark-active { color: hsl(43 96% 56%); }
.bookmark-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  background: hsl(43 96% 56% / 0.12);
  color: hsl(43 96% 56%);
  border: 1px solid hsl(43 96% 56% / 0.25);
}
.skill-hint {
  font-size: 10px;
  color: hsl(var(--muted-foreground) / 0.5);
}
.note-toggle {
  color: hsl(var(--muted-foreground));
}
.note-textarea {
  margin-top: 4px;
  width: 100%;
  background: hsl(var(--secondary));
  border: 1px solid hsl(var(--border));
  border-radius: 6px;
  color: hsl(var(--foreground));
  font-size: 11px;
  padding: 6px 8px;
  resize: none;
  font-family: inherit;
  line-height: 1.4;
}
@media (pointer: coarse) {
  .note-textarea {
    font-size: 16px; /* verhindert Auto-Zoom auf iOS/Android */
  }
}
.status-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  background: hsl(var(--secondary));
  color: hsl(var(--muted-foreground));
  border: 1px solid hsl(var(--border));
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.status-badge:hover {
  background: hsl(var(--accent));
  color: hsl(var(--foreground));
}
</style>

<!-- Global styles for teleported picker (not scoped) -->
<style>
.status-picker-floating {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 140px;
  box-shadow: 0 4px 16px hsl(0 0% 0% / 0.4);
}
.status-picker-option {
  text-align: left;
  padding: 6px 10px;
  border-radius: 5px;
  font-size: 12px;
  background: transparent;
  color: hsl(var(--foreground));
  border: none;
  cursor: pointer;
  transition: background 0.1s;
  width: 100%;
}
.status-picker-option:hover {
  background: hsl(var(--accent));
}
.status-picker-option.active {
  background: hsl(var(--primary) / 0.15);
  color: hsl(var(--primary));
}
</style>
