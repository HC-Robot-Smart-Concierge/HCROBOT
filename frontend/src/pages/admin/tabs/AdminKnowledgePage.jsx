import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { CatalogRequestHistory } from '../../../components/dashboard/CatalogRequestHistory';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  fetchScenarios,
  createScenario,
  updateScenario,
  deleteScenario,
  reloadScenariosCache,
  generateScenarioAudio,
  generateAllScenariosAudio,
} from '../../../services/scenariosApi';
import {
  fetchRAGStats,
  fetchRAGSources,
  syncObsidianVault,
  syncBilingualKnowledge,
  saveRAGSourceFile,
  uploadRAGFile,
  deleteRAGSource,
  fetchServiceCatalog,
  fetchAdminCatalogRequests,
  reviewAdminCatalogRequest,
  saveServiceCatalog,
  syncServiceCatalogKnowledge,
} from '../../../services/knowledgeApi';
import { getVoiceSettings, updateVoiceSettings } from '../../../services/aiApi';
import { useSpeechSynthesis } from '../../../hooks/useSpeechSynthesis';
import {
  DEFAULT_EN_VOICE,
  DEFAULT_VI_VOICE,
  formatVoiceOptionLabel,
  groupViVoicesByGender,
  normalizeAvailableViVoices,
  normalizeViVoiceName,
} from '../../../utils/voiceCatalogHelpers';
import { Pagination } from '../../../components/common/Pagination';
import { useLanguage } from '../../../context/LanguageContext';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { formatSystemIsoDateTime } from '../../../utils/systemTimezone';
import {
  Plus,
  RefreshCw,
  Zap,
  Edit2,
  Trash2,
  CheckCircle2,
  XCircle,
  MapPin,
  Video,
  Utensils,
  ConciergeBell,
  Car,
  Bot,
  Layers,
  X,
  Sparkles,
  Volume2,
  Play,
  Square,
  UploadCloud,
  FileText,
  FileCode,
  Download,
  Folder,
  Eye,
  Save,
  File,
  Check,
  ArrowRight,
  Table as TableIcon,
  Maximize2,
  Minimize2,
  Languages,
  BookOpen,
  AlertTriangle,
  Copy,
} from 'lucide-react';
import { KnowledgeTableEditor } from '../../../components/admin/KnowledgeTableEditor';
import { catalogSources, readCatalogDocument } from '../../../utils/adminCatalogDocument';
import { extractMarkdownTables } from '../../../utils/markdownTableHelper';
import { buildScenarioActionPayload, formatScenarioTriggers, parseScenarioTriggers } from '../../../utils/scenarioTriggerFields';
import { AdminKnowledgePersonaTab } from './knowledge/AdminKnowledgePersonaTab';
import { AdminKnowledgeFloorMapTab } from './knowledge/AdminKnowledgeFloorMapTab';
import { HOTEL_FLOORS, HOTEL_DESTINATIONS } from '../../../components/robot/FloorMap';
import { buildDynamicMapData, useGuestMapConfig } from '../../../services/guestMapApi';
import {
  FilterBar,
  FilterButton,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
} from '../../../components/common/FilterBar';

const CATEGORY_MAP = {
  facility: { labelVI: 'Tiện ích', labelEN: 'Amenities', bg: '#EDE9FE', text: '#6D28D9', border: '#DDD6FE' },
  faq: { labelVI: 'Hỏi đáp (FAQ)', labelEN: 'FAQ', bg: '#E0F2FE', text: '#0369A1', border: '#BAE6FD' },
  greeting: { labelVI: 'Lời chào', labelEN: 'Greetings', bg: '#FEF3C7', text: '#B45309', border: '#FDE68A' },
  service: { labelVI: 'Dịch vụ', labelEN: 'Services', bg: '#DCFCE7', text: '#15803D', border: '#BBF7D0' },
  chitchat: { labelVI: 'Trò chuyện', labelEN: 'Small Talk', bg: '#F3F4F6', text: '#374151', border: '#E5E7EB' },
};

const getCategoryLabel = (cat, isEN) => {
  const item = CATEGORY_MAP[cat];
  if (!item) return cat;
  return isEN ? item.labelEN : item.labelVI;
};

const DEFAULT_FORM_STATE = {
  title: '',
  category: 'faq',
  match_keywords: '',
  match_type: 'keyword',
  response_vi: '',
  response_en: '',
  action_type: 'none',
  original_action_type: 'none',
  original_action_payload: null,
  destination_key: '',
  eye_expression: 'none',
  is_fast_path: true,
  is_active: true,
  priority: 50,
};

export const AdminKnowledgePage = ({ activeSubView = 'sources' }) => {
  const { t, language } = useLanguage();
  const { timezone: systemTimezone } = useSystemSettings();
  const isEN = language === 'EN';

  const currentTab = activeSubView === 'vault' ? 'sources' : activeSubView;
  const isServiceCatalog = currentTab === 'service_catalog';

  // Toast message
  const [actionMessage, showNotification, dismissToast] = useTemporaryNotification();
  // =========================================================================
  // VIEW 1: RAG KNOWLEDGE VAULT & SOURCES STATE
  // =========================================================================
  const [stats, setStats] = useState({
    total_docs: 0,
    total_chunks: 0,
    total_kb: 0,
    vault_files: 0,
    rag_health_percent: 100,
    last_synced: isEN ? 'Active' : 'Hoạt động',
  });
  const [sources, setSources] = useState([]);
  const [isLoadingRAG, setIsLoadingRAG] = useState(false);
  const [serviceCatalog, setServiceCatalog] = useState({});
  const [catalogError, setCatalogError] = useState(false);
  const [isSyncingCatalog, setIsSyncingCatalog] = useState(false);
  const [catalogSyncWarning, setCatalogSyncWarning] = useState('');
  const [showCatalogRequests, setShowCatalogRequests] = useState(false);
  const catalogFiles = useMemo(
    () => catalogSources(serviceCatalog, isEN, systemTimezone),
    [serviceCatalog, isEN, systemTimezone]
  );
  const visibleSources = isServiceCatalog ? catalogFiles : sources;

  // Upload file state
  const [selectedUploadFile, setSelectedUploadFile] = useState(null);
  const [uploadCategory, setUploadCategory] = useState('general');
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef(null);

  // Markdown Editor / Preview Modal State
  const [editingSourceFile, setEditingSourceFile] = useState(null); // { filename, content, isNew }
  const [sourceMarkdownContent, setSourceMarkdownContent] = useState('');
  const [newSourceFileName, setNewSourceFileName] = useState('');
  const [editorModeTab, setEditorModeTab] = useState('table'); // 'table' | 'edit' | 'preview'
  const [isSourceModalMaximized, setIsSourceModalMaximized] = useState(false);
  const [isSavingSource, setIsSavingSource] = useState(false);
  const [sourceSaveError, setSourceSaveError] = useState('');

  // =========================================================================
  // VIEW 2: FAST-PATH SCENARIOS STATE
  // =========================================================================
  const [scenarios, setScenarios] = useState([]);
  const [isLoadingScenarios, setIsLoadingScenarios] = useState(false);
  const [categoryFilters, setCategoryFilters] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [fastPathOnly, setFastPathOnly] = useState(false);

  // Modal State (Create/Edit Scenario)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(DEFAULT_FORM_STATE);
  // Điểm đến lấy từ Sơ đồ tầng (Floor Maps & QR) để kịch bản "Hiện bản đồ" luôn trỏ đúng mã
  const { config: guestMapConfig } = useGuestMapConfig();
  const mapDestinations = React.useMemo(
    () => buildDynamicMapData(guestMapConfig, HOTEL_FLOORS, HOTEL_DESTINATIONS).destinations,
    [guestMapConfig]
  );
  const mapDestinationOptions = React.useMemo(
    () => Object.values(mapDestinations)
      .map((d) => ({ id: d.id, label: `${d.name} · ${d.floorLevel}` }))
      .sort((a, b) => a.label.localeCompare(b.label, 'vi')),
    [mapDestinations]
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Pagination State for Scenarios Table
  const [currentPage, setCurrentPage] = useState(1);
  const scenarioPageSize = 10;

  // Custom Delete Confirmation Modal State
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Markdown Authoring Guide State
  const [isShowMdGuide, setIsShowMdGuide] = useState(false);
  const [isTemplateCopied, setIsTemplateCopied] = useState(false);

  // Offline Voice Cache State
  const [isSyncingAllAudio, setIsSyncingAllAudio] = useState(false);
  const [generatingAudioId, setGeneratingAudioId] = useState(null);
  const [playingAudioUrl, setPlayingAudioUrl] = useState(null);
  const audioPlayerRef = useRef(null);

  // =========================================================================
  // VOICE & SPEED SETTINGS STATE (ROBOT TTS NEURAL)
  // =========================================================================
  const [voiceSettings, setVoiceSettings] = useState({
    speech_rate: 1.0,
    rate_percentage: '+0%',
    vi_voice: DEFAULT_VI_VOICE,
    en_voice: DEFAULT_EN_VOICE,
  });
  const [availableViVoices, setAvailableViVoices] = useState(() =>
    normalizeAvailableViVoices([], DEFAULT_VI_VOICE)
  );
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [tempRate, setTempRate] = useState(1.0);
  const [tempVoice, setTempVoice] = useState(DEFAULT_VI_VOICE);
  const [tempEnVoice, setTempEnVoice] = useState(DEFAULT_EN_VOICE);
  const [isSavingVoice, setIsSavingVoice] = useState(false);
  const [isTestSpeaking, setIsTestSpeaking] = useState(false);

  // Local Web Speech Synthesis for quick test preview
  const { speak, stop } = useSpeechSynthesis();

  // Load Voice Settings from backend and stay synced with Persona tab updates
  useEffect(() => {
    getVoiceSettings()
      .then((cfg) => {
        if (cfg) {
          const safeVi = normalizeViVoiceName(cfg.vi_voice, DEFAULT_VI_VOICE);
          setVoiceSettings({ ...cfg, vi_voice: safeVi });
          setTempRate(cfg.speech_rate || 1.0);
          setTempVoice(safeVi);
          setTempEnVoice(cfg.en_voice || DEFAULT_EN_VOICE);
          setAvailableViVoices(normalizeAvailableViVoices(cfg.available_vi_voices, safeVi));
        }
      })
      .catch((err) => console.warn('Could not load voice settings:', err));

    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('hcrobot_voice_settings') : null;
    if (channel) {
      channel.onmessage = (event) => {
        const data = event?.data;
        if (!data) return;
        const safeVi = normalizeViVoiceName(data.vi_voice, DEFAULT_VI_VOICE);
        setVoiceSettings((prev) => ({
          ...prev,
          ...(data.speech_rate != null ? { speech_rate: data.speech_rate } : {}),
          ...(data.vi_voice ? { vi_voice: safeVi } : {}),
        }));
        if (data.available_vi_voices) {
          setAvailableViVoices(normalizeAvailableViVoices(data.available_vi_voices, safeVi));
        }
      };
    }
    return () => {
      channel?.close();
    };
  }, []);

  const handleOpenVoiceModal = () => {
    setTempRate(voiceSettings.speech_rate || 1.0);
    setTempVoice(normalizeViVoiceName(voiceSettings.vi_voice, DEFAULT_VI_VOICE));
    setTempEnVoice(voiceSettings.en_voice || DEFAULT_EN_VOICE);
    setIsVoiceModalOpen(true);
  };

  const handleCloseVoiceModal = () => {
    stop();
    setIsTestSpeaking(false);
    setIsVoiceModalOpen(false);
  };

  const handleTestVoice = (lang = 'vi') => {
    if (isTestSpeaking) {
      stop();
      setIsTestSpeaking(false);
      return;
    }
    const isEnTarget = lang === 'en';
    const sampleText = isEnTarget
      ? 'Welcome to Aurora Grand Hotel. I am Robot Concierge, ready to assist you.'
      : 'Xin kính chào quý khách đến với khách sạn Aurora Grand. Em là Robot Lễ Tân, rất vui được hỗ trợ quý khách ạ.';
    setIsTestSpeaking(true);
    speak(sampleText, {
      rate: tempRate,
      lang: isEnTarget ? 'en-US' : 'vi-VN',
      voice: isEnTarget ? tempEnVoice : tempVoice,
      onEnd: () => setIsTestSpeaking(false),
      onError: () => setIsTestSpeaking(false),
    });
  };

  const handleSaveVoiceSettings = async () => {
    setIsSavingVoice(true);
    try {
      const updated = await updateVoiceSettings({
        speech_rate: tempRate,
        vi_voice: tempVoice,
        en_voice: tempEnVoice,
      });
      setVoiceSettings(updated);
      setIsVoiceModalOpen(false);
      showNotification(t('knowledgeNotifyVoiceSaved').replace('{rate}', tempRate));
    } catch {
      showNotification(t('knowledgeNotifyVoiceSaveError'));
    } finally {
      setIsSavingVoice(false);
    }
  };

  // =========================================================================
  // DATA LOADERS
  // =========================================================================
  const loadRAGData = async () => {
    setIsLoadingRAG(true);
    try {
      const [st, src] = await Promise.all([
        fetchRAGStats(),
        fetchRAGSources(),
      ]);
      setStats(st || {});
      setSources(src?.sources || []);
    } catch (err) {
      console.warn('Failed to load RAG data:', err);
    } finally {
      setIsLoadingRAG(false);
    }
  };

  const loadServiceCatalog = async () => {
    setCatalogError(false);
    try {
      setServiceCatalog(await fetchServiceCatalog());
    } catch {
      setCatalogError(true);
    }
  };

  const handleSyncCatalogKnowledge = async () => {
    setIsSyncingCatalog(true);
    setCatalogSyncWarning('');
    try {
      await syncServiceCatalogKnowledge();
      showNotification(isEN ? 'Service catalog synced to AI knowledge.' : 'Đã đồng bộ danh mục dịch vụ vào kho tri thức AI.');
    } catch {
      setCatalogSyncWarning('sync_failed');
    } finally {
      setIsSyncingCatalog(false);
    }
  };

  const loadScenariosData = async () => {
    setIsLoadingScenarios(true);
    try {
      const res = await fetchScenarios({
        category: 'All',
        search: searchQuery,
      });
      setScenarios(res.items || []);
    } catch (err) {
      console.warn('Error loading scenarios:', err);
    } finally {
      setIsLoadingScenarios(false);
    }
  };

  useEffect(() => {
    loadRAGData();
    loadScenariosData();
  }, []);

  useEffect(() => {
    if (isServiceCatalog) loadServiceCatalog();
  }, [isServiceCatalog]);

  useEffect(() => {
    loadScenariosData();
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [categoryFilters, searchQuery, fastPathOnly]);

  // =========================================================================
  // RAG VAULT HANDLERS
  // =========================================================================
  const handleSyncObsidian = async () => {
    setIsLoadingRAG(true);
    try {
      await syncObsidianVault();
      showNotification(t('knowledgeNotifyVaultSyncSuccess').replace('{count}', sources.length));
      await loadRAGData();
    } catch {
      showNotification(t('knowledgeNotifyVaultSyncError'));
    } finally {
      setIsLoadingRAG(false);
    }
  };

  const [isSyncingBilingual, setIsSyncingBilingual] = useState(false);
  const handleSyncBilingual = async () => {
    setIsSyncingBilingual(true);
    try {
      await syncBilingualKnowledge();
      showNotification(t('knowledgeNotifyBilingualSynced'));
      await loadRAGData();
    } catch {
      showNotification(t('knowledgeNotifyVaultSyncError'));
    } finally {
      setIsSyncingBilingual(false);
    }
  };

  const handleSelectFile = (file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.md')) {
      showNotification(isEN ? 'Only Markdown (.md) files are supported for Knowledge Vault' : 'Hệ thống chỉ hỗ trợ upload file định dạng Markdown (.md)');
      return;
    }
    setSelectedUploadFile(file);
  };

  const handleUploadFileSubmit = async (e) => {
    e?.preventDefault();
    if (!selectedUploadFile) {
      showNotification(t('knowledgeDropzonePrompt'));
      return;
    }

    if (!selectedUploadFile.name.toLowerCase().endsWith('.md')) {
      showNotification(isEN ? 'Only Markdown (.md) files are supported for Knowledge Vault' : 'Hệ thống chỉ hỗ trợ upload file định dạng Markdown (.md)');
      return;
    }

    setIsUploading(true);
    try {
      await uploadRAGFile(selectedUploadFile, uploadCategory);
      showNotification(t('knowledgeNotifySourceUploaded').replace('{name}', selectedUploadFile.name));
      setSelectedUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadRAGData();
    } catch {
      showNotification(t('knowledgeNotifySourceUploadError'));
    } finally {
      setIsUploading(false);
    }
  };

  const handleOpenSourceEditor = (src, initialMode = 'table') => {
    setSourceSaveError('');
    setEditingSourceFile({ ...src, isNew: false });
    setNewSourceFileName(src.filename);
    setSourceMarkdownContent(
      src.content || `# ${src.filename}\n\n${isEN ? 'No content yet.' : 'Chưa có nội dung.'}`
    );
    setEditorModeTab(initialMode);
    setIsSourceModalMaximized(false);
  };

  const handleOpenCreateSourceModal = () => {
    setSourceSaveError('');
    setEditingSourceFile({ isNew: true, filename: '' });
    setNewSourceFileName('');
    setSourceMarkdownContent(
`---
title: ${isEN ? 'Document Title' : 'Tiêu đề tài liệu'}
category: facilities
language: ${isEN ? 'en' : 'vi'}
---

# ${isEN ? 'New Knowledge Document' : 'Tiêu Đề Tài Liệu Tri Thức Mới'}

## 1. ${isEN ? 'Overview' : 'Thông Tin Tổng Quan'}
${isEN ? 'Enter hotel policies, amenities or directions for Robot Concierge here...' : 'Nhập nội dung quy định, tiện ích hoặc hướng dẫn cho Robot Concierge tại đây...'}
`
    );
    setEditorModeTab('table');
    setIsSourceModalMaximized(false);
  };

  const handleSaveSourceMarkdown = async () => {
    if (!editingSourceFile || editingSourceFile.readOnly || (editingSourceFile.isCatalog && isSyncingCatalog)) return;

    if (editingSourceFile.isCatalog) {
      setSourceSaveError('');
      let entries;
      try {
        entries = readCatalogDocument(sourceMarkdownContent, editingSourceFile, isEN);
      } catch (error) {
        setSourceSaveError(error.message);
        return;
      }
      if (!entries.length) {
        setEditingSourceFile(null);
        return;
      }
      setIsSavingSource(true);
      try {
        const result = await saveServiceCatalog(editingSourceFile.key, entries);
        setEditingSourceFile(null);
        setCatalogSyncWarning(result.knowledge_synced ? '' : 'saved_pending');
        if (result.knowledge_synced) {
          showNotification(isEN ? 'Service catalog saved and synced to AI knowledge.'
            : 'Đã lưu danh mục dịch vụ và đồng bộ vào kho tri thức AI.');
        }
        await loadServiceCatalog();
      } catch (error) {
        const messages = {
          409: isEN ? 'Some entries have changed. Reopen the document to load the latest data.'
            : 'Có mục đã thay đổi. Mở lại tài liệu để lấy dữ liệu mới nhất.',
          422: isEN ? 'Check the values in the edited rows.' : 'Kiểm tra lại giá trị ở các dòng đã sửa.',
        };
        setSourceSaveError(messages[error.status] ?? (isEN ? 'Could not save the catalog.' : 'Không thể lưu danh mục.'));
        if (error.status === 409) await loadServiceCatalog();
      } finally {
        setIsSavingSource(false);
      }
      return;
    }

    let targetFilename = editingSourceFile.filename;
    if (editingSourceFile.isNew) {
      const cleanName = newSourceFileName.trim();
      if (!cleanName) {
        showNotification(t('knowledgeModalNewFilePlaceholder'));
        return;
      }
      targetFilename = cleanName.endsWith('.md') || cleanName.endsWith('.txt') ? cleanName : `${cleanName}.md`;
    }

    setIsSavingSource(true);
    try {
      await saveRAGSourceFile(targetFilename, sourceMarkdownContent);
      showNotification(t('knowledgeNotifySourceSaved').replace('{name}', targetFilename));
      setEditingSourceFile(null);
      await loadRAGData();
    } catch {
      showNotification(t('knowledgeNotifySourceSaveError'));
    } finally {
      setIsSavingSource(false);
    }
  };

  const handleDownloadCatalog = () => {
    const url = URL.createObjectURL(new Blob([sourceMarkdownContent], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = editingSourceFile.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDeleteSourceFile = (filename) => {
    setDeleteConfirmTarget({ type: 'file', filename, title: filename });
  };

  const handleExecuteConfirmDelete = async () => {
    if (!deleteConfirmTarget) return;
    setIsDeleting(true);
    try {
      if (deleteConfirmTarget.type === 'file') {
        await deleteRAGSource(deleteConfirmTarget.filename);
        showNotification(t('knowledgeNotifySourceDeleted').replace('{name}', deleteConfirmTarget.filename));
        await loadRAGData();
      } else if (deleteConfirmTarget.type === 'scenario') {
        await deleteScenario(deleteConfirmTarget.id);
        showNotification(t('knowledgeNotifyScenarioDeleted').replace('{title}', deleteConfirmTarget.title));
        await loadScenariosData();
      }
      setDeleteConfirmTarget(null);
    } catch {
      showNotification(isEN ? 'Could not delete the selected item.' : 'Không thể xóa mục đã chọn.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCopyStarterTemplate = () => {
    const templateText = `---
title: Tiêu Đề Tài Liệu Tri Thức Mới
category: hotel_facilities
hotel: Aurora Grand Hotel
language: ${isEN ? 'en' : 'vi'}
tags: [tien_nghi, dich_vu, huong_dan]
---

# TIÊU ĐỀ TÀI LIỆU CHÍNH

Mô tả ngắn gọn về phạm vi và nội dung của tài liệu tại đây.

---

## 1. TÊN KHU VỰC HOẶC DỊCH VỤ — TẦNG X

### Vị trí và Giờ hoạt động
- **Vị trí:** Tầng X, mô tả lối đi chi tiết.
- **Giờ mở cửa:** Phục vụ từ **06:00 đến 22:00**.
- **Đối tượng & Chi phí:** Hoàn toàn MIỄN PHÍ cho khách lưu trú.

### Danh mục trang thiết bị & Tiện ích
- Liệt kê trang thiết bị chính thứ nhất.
- Liệt kê trang thiết bị chính thứ hai.
- Tiện ích miễn phí kèm theo (khăn, nước uống, hướng dẫn viên).

---

## 2. BẢNG TỔNG HỢP TRA CỨU NHANH

| Hạng Mục | Vị Trí | Giờ Phục Vụ | Ghi Chú |
|---|---|---|---|
| Dịch vụ 1 | Tầng X | 24/7 | Miễn phí |
| Dịch vụ 2 | Tầng Y | 06:00 - 22:00 | Đặt trước 30 phút |

---

## 3. KỊCH BẢN HỎI ĐÁP MẪU CHO ROBOT

1. **Khách hỏi:** "Câu hỏi thường gặp của khách lưu trú?"
   - **Robot trả lời:** "Dạ câu trả lời lễ phép, chu đáo và chính xác theo phong cách 5 sao của Robot Concierge tại đây ạ!"
`;
    navigator.clipboard.writeText(templateText);
    setIsTemplateCopied(true);
    showNotification(t('knowledgeTemplateCopied'));
    setTimeout(() => setIsTemplateCopied(false), 2500);
  };

  // =========================================================================
  // SCENARIO HANDLERS
  // =========================================================================
  const handleReloadCache = async () => {
    setIsLoadingScenarios(true);
    try {
      const res = await reloadScenariosCache();
      showNotification(t('knowledgeNotifyScenarioCacheReloaded').replace('{count}', totalFastPath));
      await loadScenariosData();
    } catch {
      showNotification(t('knowledgeNotifyScenarioCacheError'));
    } finally {
      setIsLoadingScenarios(false);
    }
  };

  const handleGenerateAudio = async (scenarioId) => {
    setGeneratingAudioId(scenarioId);
    try {
      const updated = await generateScenarioAudio(scenarioId);
      setScenarios((prev) =>
        prev.map((s) => (s.id === scenarioId ? { ...s, ...updated } : s))
      );
      showNotification(isEN ? 'Audio is ready.' : 'Đã tạo âm thanh.');
    } catch {
      showNotification(isEN ? 'Could not generate audio.' : 'Không thể tạo âm thanh.');
    } finally {
      setGeneratingAudioId(null);
    }
  };

  const handleGenerateAllAudio = async () => {
    setIsSyncingAllAudio(true);
    try {
      await generateAllScenariosAudio(true);
      showNotification(isEN ? 'All Fast-Path audio synced.' : 'Đã đồng bộ âm thanh Fast-Path.');
      await loadScenariosData();
    } catch {
      showNotification(isEN ? 'Could not sync audio.' : 'Không thể đồng bộ âm thanh.');
    } finally {
      setIsSyncingAllAudio(false);
    }
  };

  useEffect(() => {
    return () => {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current.src = '';
        audioPlayerRef.current = null;
      }
    };
  }, []);

  const handlePlayAudio = (url) => {
    if (!url) return;
    if (playingAudioUrl === url) {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current.currentTime = 0;
      }
      setPlayingAudioUrl(null);
      return;
    }

    try {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current.currentTime = 0;
      } else {
        audioPlayerRef.current = new Audio();
      }

      audioPlayerRef.current.onended = () => setPlayingAudioUrl(null);
      audioPlayerRef.current.onerror = () => {
        setPlayingAudioUrl(null);
        showNotification(
          isEN
            ? 'Cannot play audio file (file missing or network error)'
            : 'Không thể phát file âm thanh (file chưa tồn tại hoặc lỗi mạng)'
        );
      };

      // Bust browser cache to prevent serving cached HTML from before proxy was active
      const playUrl = url.includes('?') ? `${url}&_t=${Date.now()}` : `${url}?_t=${Date.now()}`;
      audioPlayerRef.current.src = playUrl;
      setPlayingAudioUrl(url);

      const playPromise = audioPlayerRef.current.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          setPlayingAudioUrl(null);
          showNotification(
            isEN
              ? 'Audio playback blocked by browser or unavailable'
              : 'Trình duyệt chặn autoplay hoặc file âm thanh không khả dụng'
          );
        });
      }
    } catch {
      setPlayingAudioUrl(null);
    }
  };

  const handleOpenCreateModal = () => {
    setEditingId(null);
    setFormData(DEFAULT_FORM_STATE);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (item) => {
    setEditingId(item.id);
    const matchType = item.match_type || 'keyword';
    const destKey = item.action_payload?.destination_key || '';
    const eyeExpr = item.action_payload?.eye_expression || 'none';

    setFormData({
      title: item.title || '',
      category: item.category || 'faq',
      match_keywords: formatScenarioTriggers(item.match_keywords, matchType),
      match_type: matchType,
      response_vi: item.response_vi || '',
      response_en: item.response_en || '',
      action_type: item.action_type || 'none',
      original_action_type: item.action_type || 'none',
      original_action_payload: item.action_payload ?? null,
      destination_key: destKey,
      eye_expression: eyeExpr,
      is_fast_path: item.is_fast_path !== undefined ? item.is_fast_path : true,
      is_active: item.is_active !== undefined ? item.is_active : true,
      priority: item.priority || 50,
    });
    setIsModalOpen(true);
  };

  const handleSubmitModal = async (e) => {
    e.preventDefault();
    if (!formData.title.trim() || !formData.response_vi.trim()) {
      showNotification(t('knowledgePlaceholderScenarioTitle'));
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        title: formData.title.trim(),
        category: formData.category,
        match_keywords: parseScenarioTriggers(formData.match_keywords, formData.match_type),
        match_type: formData.match_type,
        response_vi: formData.response_vi.trim(),
        response_en: formData.response_en.trim() || null,
        action_type: formData.action_type,
        action_payload: buildScenarioActionPayload(formData),
        is_fast_path: formData.is_fast_path,
        is_active: formData.is_active,
        priority: Number(formData.priority) || 0,
      };

      if (editingId) {
        await updateScenario(editingId, payload);
        showNotification(t('knowledgeNotifyScenarioUpdated').replace('{title}', payload.title));
      } else {
        await createScenario(payload);
        showNotification(t('knowledgeNotifyScenarioCreated').replace('{title}', payload.title));
      }

      setIsModalOpen(false);
      await loadScenariosData();
    } catch {
      showNotification(t('knowledgeNotifyScenarioSaveError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteScenario = (id, title) => {
    setDeleteConfirmTarget({ type: 'scenario', id, title });
  };

  const displayScenarios = scenarios.filter((scn) => {
    if (categoryFilters.length > 0 && !categoryFilters.includes(scn.category)) return false;
    if (fastPathOnly && !scn.is_fast_path) return false;
    return true;
  });

  const hasScenarioFilters = Boolean(
    searchQuery.trim() || categoryFilters.length > 0 || fastPathOnly
  );

  const handleClearScenarioFilters = () => {
    setSearchQuery('');
    setCategoryFilters([]);
    setFastPathOnly(false);
  };

  const paginatedScenarios = displayScenarios.slice(
    (currentPage - 1) * scenarioPageSize,
    currentPage * scenarioPageSize
  );

  const totalFastPath = scenarios.filter((s) => s.is_fast_path).length;
  const totalActive = scenarios.filter((s) => s.is_active).length;

  // Simple Markdown renderer for preview
  const renderMarkdownPreview = (text) => {
    if (!text) return <p className="text-stone-500 italic">{isEN ? 'No document content.' : 'Chưa có nội dung văn bản.'}</p>;
    const lines = text.split('\n');
    const tables = new Map(extractMarkdownTables(text).map((table) => [table.startLine, table]));
    let tableEnd = -1;
    return (
      <div className="space-y-2 text-xs leading-relaxed text-stone-800">
        {lines.map((l, i) => {
          const table = tables.get(i);
          if (table) {
            tableEnd = table.endLine;
            return <div key={i} className="overflow-x-auto rounded-lg border border-[#E0D0B4]">
              <table className="w-full border-collapse text-left">
                <thead className="bg-stone-100"><tr>{table.headers.map((cell, index) =>
                  <th key={index} scope="col" className="min-w-24 border-b border-[#E0D0B4] px-3 py-2">{cell}</th>
                )}</tr></thead>
                <tbody>{table.rows.map((row, rowIndex) =>
                  <tr key={rowIndex} className="border-b border-[#E8DCC6]">{row.map((cell, cellIndex) =>
                    <td key={cellIndex} className="whitespace-pre-wrap align-top px-3 py-2">{cell}</td>
                  )}</tr>
                )}</tbody>
              </table>
            </div>;
          }
          if (i <= tableEnd) return null;
          const t = l.trim();
          if (t.startsWith('# ')) {
            return <h1 key={i} className="text-base font-black text-stone-900 border-b pb-1 pt-2">{t.slice(2)}</h1>;
          }
          if (t.startsWith('## ')) {
            return <h2 key={i} className="text-sm font-bold text-stone-900 border-b pb-1 pt-2">{t.slice(3)}</h2>;
          }
          if (t.startsWith('### ')) {
            return <h3 key={i} className="text-xs font-bold text-stone-900 pt-1">{t.slice(4)}</h3>;
          }
          if (t.startsWith('- ') || t.startsWith('* ')) {
            return <li key={i} className="ml-4 list-disc text-stone-700">{t.slice(2)}</li>;
          }
          if (t.startsWith('|')) {
            return <div key={i} className="font-mono text-[11px] bg-stone-100 px-2 py-0.5 rounded overflow-x-auto">{t}</div>;
          }
          if (!t) return <div key={i} className="h-1.5" />;
          return <p key={i} className="text-stone-700">{t}</p>;
        })}
      </div>
    );
  };

  return (
    <div className="w-full flex flex-col min-h-full pb-8 font-sans select-none" style={{ color: '#252823' }}>
      <ToastNotification message={actionMessage} onClose={dismissToast} />
      {isServiceCatalog && showCatalogRequests && (
        <CatalogRequestHistory english={isEN} onClose={() => setShowCatalogRequests(false)}
          load={fetchAdminCatalogRequests} review={reviewAdminCatalogRequest}
          onReviewed={(ticket) => {
            if (ticket.status === 'approved') {
              if (!ticket.knowledge_synced) setCatalogSyncWarning('saved_pending');
              loadServiceCatalog();
              showNotification(isEN ? 'Request approved and applied.' : 'Đã duyệt và áp dụng thay đổi.');
            } else {
              showNotification(isEN ? 'Request rejected.' : 'Đã từ chối phiếu.');
            }
          }} />
      )}

      {/* TOP HEADER BAR */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        {/* Title and Subtitle */}
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#252823' }}>
            {isServiceCatalog ? t('adminSubServiceCatalog') : currentTab === 'sources'
              ? t('knowledgeSourcesTitle')
              : currentTab === 'scenarios'
              ? t('knowledgeScenariosTitle')
              : currentTab === 'floor_maps'
              ? (isEN ? 'Floor Maps & QR Wayfinding' : 'Sơ Đồ Tầng & Chỉ Đường QR')
              : isEN ? 'AI Persona & Voice Tone Settings' : 'Cấu hình Nhân dạng & Giọng điệu AI'}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {isServiceCatalog
              ? (isEN ? 'View and edit the hotel’s service catalogs.' : 'Xem và chỉnh sửa danh mục dịch vụ của khách sạn.')
              : currentTab === 'sources'
              ? t('knowledgeSourcesSubtitle')
              : currentTab === 'scenarios'
              ? t('knowledgeScenariosSubtitle')
              : currentTab === 'floor_maps'
              ? (isEN
                  ? 'Manage dynamic floors, upload floor plans, and draw Leg 1 & Leg 2 navigation paths.'
                  : 'Quản lý tầng động, tải ảnh sơ đồ và vẽ đường chỉ dẫn Chặng 1 (ra thang máy) & Chặng 2 (tới điểm đến).')
              : isEN
              ? 'Customize robot name, hotel branding, forms of address, and empathy scripts.'
              : 'Tùy biến tên robot, tên khách sạn, đại từ xưng hô, câu mời quét QR và kịch bản thấu cảm phát thanh.'}
          </p>
        </div>

        {/* Header Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {isServiceCatalog && <>
            <button type="button" onClick={() => setShowCatalogRequests(true)}
              className="rounded-lg border border-[#D3BF9C] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#F2ECE1]">
              {isEN ? 'Change requests' : 'Phiếu thay đổi'}
            </button>
            <button type="button" onClick={handleSyncCatalogKnowledge} disabled={isSyncingCatalog || isSavingSource}
              className="flex items-center gap-1.5 rounded-lg border border-[#D3BF9C] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#F2ECE1] disabled:opacity-60">
              <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isSyncingCatalog ? 'animate-spin' : ''}`} />
              {isSyncingCatalog
                ? (isEN ? 'Syncing AI knowledge…' : 'Đang đồng bộ tri thức AI…')
                : (isEN ? 'Sync AI knowledge' : 'Đồng bộ tri thức AI')}
            </button>
          </>}
          {currentTab === 'sources' && (
            <>
              <button
                onClick={handleSyncObsidian}
                disabled={isLoadingRAG}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={t('knowledgeBtnSyncVaultTooltip')}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRAG ? 'animate-spin' : ''}`} />
                <span>{t('knowledgeBtnSyncVault')}</span>
              </button>

              <button
                onClick={handleSyncBilingual}
                disabled={isSyncingBilingual}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={t('knowledgeBtnSyncBilingualTooltip')}
              >
                <Languages className={`w-3.5 h-3.5 ${isSyncingBilingual ? 'animate-spin' : ''}`} />
                <span>{t('knowledgeBtnSyncBilingual')}</span>
              </button>

              <button
                onClick={() => setIsShowMdGuide(true)}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={t('knowledgeBtnMdGuideTooltip')}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>{t('knowledgeBtnMdGuide')}</span>
              </button>

              <button
                onClick={handleOpenCreateSourceModal}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={t('knowledgeBtnNewDocTooltip')}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('knowledgeBtnNewDoc')}</span>
              </button>
            </>
          )}

          {currentTab === 'scenarios' && (
            <>
              <button
                onClick={handleGenerateAllAudio}
                disabled={isSyncingAllAudio || isLoadingScenarios}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={isEN ? 'Prepare audio for all Fast-Path responses' : 'Chuẩn bị âm thanh cho các câu trả lời Fast-Path'}
              >
                <Volume2 className={`w-3.5 h-3.5 ${isSyncingAllAudio ? 'animate-pulse' : ''}`} />
                <span>{isSyncingAllAudio ? (isEN ? 'Syncing Audio...' : 'Đang đồng bộ...') : (isEN ? 'Sync Offline Audio' : 'Đồng bộ giọng Offline')}</span>
              </button>

              <button
                onClick={handleReloadCache}
                disabled={isLoadingScenarios}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
                title={t('knowledgeBtnReloadCacheTooltip')}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingScenarios ? 'animate-spin' : ''}`} />
                <span>{t('knowledgeBtnReloadCache')}</span>
              </button>

              <button
                onClick={handleOpenCreateModal}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
                style={{
                  backgroundColor: '#F2ECE1',
                  color: '#252823',
                  borderColor: '#D3BF9C',
                }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('knowledgeBtnAddScenario')}</span>
              </button>
            </>
          )}

          {!isServiceCatalog && <button
            onClick={handleOpenVoiceModal}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#F2ECE1]/80"
            style={{
              backgroundColor: '#F2ECE1',
              color: '#252823',
              borderColor: '#D3BF9C',
            }}
            title={t('knowledgeBtnSpeechRateTooltip')}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>{t('knowledgeBtnSpeechRate').replace('{rate}', voiceSettings.speech_rate)}</span>
          </button>}
        </div>
      </div>

      {/* =================================================================== */}
      {/* VIEW 1: KHO TRI THỨC RAG & TẢI FILE NGUỒN (SOURCES / VAULT)          */}
      {/* =================================================================== */}
      {(currentTab === 'sources' || isServiceCatalog) && (
        <div className="p-5 space-y-4">
          {currentTab === 'sources' && <div className="space-y-4">
          {/* 4 KPI METRICS CARDS */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div
              className="p-3.5 rounded-xl border flex flex-col justify-between"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                  {t('knowledgeCardTotalFiles')}
                </span>
                <FileText className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1.5">
                <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                  {sources.length}
                </span>
              </div>
            </div>

            <div
              className="p-3.5 rounded-xl border flex flex-col justify-between"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                  {t('knowledgeCardStorageSize')}
                </span>
                <Folder className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1.5">
                <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                  {sources.reduce((acc, c) => acc + (Number(c.file_size_kb) || 0), 0).toFixed(1)}
                </span>
                <span className="text-xs" style={{ color: '#4E4A42' }}>KB</span>
              </div>
            </div>

            <div
              className="p-3.5 rounded-xl border flex flex-col justify-between"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                  {t('knowledgeCardAiHealth')}
                </span>
                <CheckCircle2 className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1.5">
                <span className="text-2xl font-bold font-mono" style={{ color: '#252823' }}>
                  {stats.rag_health_percent || 100}%
                </span>
              </div>
            </div>

            <div
              className="p-3.5 rounded-xl border flex flex-col justify-between"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                  {t('knowledgeCardAiMemory')}
                </span>
                <Sparkles className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1.5">
                <span className="text-lg font-bold truncate" style={{ color: '#252823' }}>
                  {stats.last_synced === 'Vừa đồng bộ'
                    ? (isEN ? 'Just synced' : 'Vừa đồng bộ')
                    : stats.last_synced === 'Just now'
                    ? (isEN ? 'Just now' : 'Vừa xong')
                    : stats.last_synced || t('knowledgeCardActive')}
                </span>
              </div>
            </div>
          </div>

          {/* UPLOAD NEW KNOWLEDGE FILE CARD */}
          <div
            className="p-5 rounded-2xl border bg-white shadow-none space-y-4"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b pb-3" style={{ borderColor: '#E0D0B4' }}>
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                  {t('knowledgeUploadCardTitle')}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: '#4E4A42' }}>
                  {t('knowledgeUploadCardSub')}
                </p>
              </div>

              {selectedUploadFile && (
                <span
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border"
                  style={{
                    backgroundColor: '#FAF6EB',
                    color: '#252823',
                    borderColor: '#D3BF9C',
                  }}
                >
                  {t('knowledgeDropzoneSelected')
                    .replace('{name}', selectedUploadFile.name)
                    .replace('{size}', (selectedUploadFile.size / 1024).toFixed(1))}
                </span>
              )}
            </div>

            <form onSubmit={handleUploadFileSubmit} className="space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* File Dropzone Input */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                      handleSelectFile(e.dataTransfer.files[0]);
                    }
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`md:col-span-2 p-4 rounded-xl border-2 border-dashed transition-all cursor-pointer flex flex-col items-center justify-center text-center gap-1.5 ${
                    isDragOver || selectedUploadFile
                      ? 'border-[#9E8055] bg-[#FAF6EB]/70'
                      : 'border-[#D3BF9C] hover:border-[#8A8173] bg-[#FCFAF4]'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        handleSelectFile(e.target.files[0]);
                      }
                    }}
                    className="hidden"
                  />

                  {selectedUploadFile ? (
                    <div className="flex items-center gap-2 text-xs font-bold" style={{ color: '#252823' }}>
                      <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: '#252823' }} />
                      <span>
                        {selectedUploadFile.name} ({(selectedUploadFile.size / 1024).toFixed(1)} KB) {t('knowledgeDropzoneReselect')}
                      </span>
                    </div>
                  ) : (
                    <>
                      <UploadCloud className="w-6 h-6" style={{ color: '#4E4A42' }} />
                      <div className="text-xs font-bold" style={{ color: '#252823' }}>
                        {t('knowledgeDropzonePrompt')}
                      </div>
                    </>
                  )}
                </div>

                {/* Category & Action Button */}
                <div
                  className="flex flex-col justify-between gap-3 p-3 rounded-xl border"
                  style={{ backgroundColor: '#FCFAF4', borderColor: '#E0D0B4' }}
                >
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#252823' }}>
                      {t('knowledgeLabelCategory')}
                    </label>
                    <select
                      value={uploadCategory}
                      onChange={(e) => setUploadCategory(e.target.value)}
                      className="w-full px-3 py-2 bg-white border rounded-lg text-xs font-semibold focus:outline-none cursor-pointer"
                      style={{ borderColor: '#D3BF9C', color: '#252823' }}
                    >
                      <option value="facilities">{t('knowledgeOptFacilities')}</option>
                      <option value="dining">{t('knowledgeOptDining')}</option>
                      <option value="services">{t('knowledgeOptServices')}</option>
                      <option value="policies">{t('knowledgeOptPolicies')}</option>
                      <option value="general">{t('knowledgeOptGeneral')}</option>
                    </select>
                  </div>

                  <button
                    type="submit"
                    disabled={isUploading || !selectedUploadFile}
                    className="w-full py-2.5 px-4 rounded-xl text-xs font-bold cursor-pointer transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90"
                    style={{
                      backgroundColor: '#252823',
                      color: '#FAF6EB',
                    }}
                  >
                    {isUploading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>{t('knowledgeBtnUploadingIngest')}</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="w-4 h-4" />
                        <span>{t('knowledgeBtnUploadIngest')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>

          </div>}
          {isServiceCatalog && catalogError && (
            <p role="alert" className="text-xs text-rose-800">
              {isEN ? 'Could not load the service catalogs. Refresh to try again.' : 'Không thể tải danh mục dịch vụ. Làm mới để thử lại.'}
            </p>
          )}
          {isServiceCatalog && catalogSyncWarning && (
            <p role="alert" className="rounded-lg border border-[#D3BF9C] bg-white px-4 py-3 text-xs text-rose-800">
              {catalogSyncWarning === 'saved_pending'
                ? (isEN ? 'Changes saved. AI knowledge has not updated yet. Select Sync AI knowledge to retry.'
                  : 'Đã lưu thay đổi. Tri thức AI chưa cập nhật. Bấm Đồng bộ tri thức AI để thử lại.')
                : (isEN ? 'Could not update AI knowledge. Please try again.'
                  : 'Chưa cập nhật được tri thức AI. Vui lòng thử lại.')}
            </p>
          )}

          {/* ACTIVE SOURCE FILES TABLE */}
          <div
            className="rounded-xl border overflow-hidden shadow-none bg-white"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="py-3 px-4 border-b flex items-center justify-between" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
              <span className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                {isServiceCatalog
                  ? (isEN ? `Catalog documents (${visibleSources.length})` : `Tài liệu danh mục (${visibleSources.length})`)
                  : t('knowledgeActiveFilesTitle').replace('{count}', visibleSources.length)}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr
                    className="border-b text-[11px] font-semibold uppercase tracking-wider"
                    style={{
                      backgroundColor: '#F2ECE1',
                      borderColor: '#D3BF9C',
                      color: '#252823',
                    }}
                  >
                    <th className="py-2.5 px-4">{t('knowledgeColFilename')}</th>
                    <th className="py-2.5 px-3 text-center w-24">{t('knowledgeColFormat')}</th>
                    <th className="py-2.5 px-3 text-center w-28">{t('knowledgeColSize')}</th>
                    <th className="py-2.5 px-3 text-center w-40">{t('knowledgeColUpdated')}</th>
                    <th className="py-2.5 px-3 text-center w-28">{t('knowledgeColStatus')}</th>
                    <th className="py-2.5 px-4 text-right w-48 whitespace-nowrap">{t('knowledgeColActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-xs" style={{ borderColor: '#E0D0B4' }}>
                  {visibleSources.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs" style={{ color: '#4E4A42' }}>
                        {t('knowledgeEmptySources')}
                      </td>
                    </tr>
                  ) : (
                    visibleSources.map((src) => (
                      <tr
                        key={src.filename}
                        className="transition-colors hover:bg-[#FAF6EB]/40"
                        style={{ borderBottom: '1px solid #F2ECE1' }}
                      >
                        <td className="py-2.5 px-4 font-mono font-bold text-xs" style={{ color: '#252823' }}>
                          <div className="flex items-center gap-2">
                            <FileCode className="w-3.5 h-3.5 shrink-0" style={{ color: '#4E4A42' }} />
                            <span className="truncate max-w-md">{src.filename}</span>
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-sans font-medium border shrink-0"
                              style={{
                                backgroundColor: '#FAF6EB',
                                color: '#252823',
                                borderColor: '#D3BF9C',
                              }}
                            >
                              {(src.language === 'vi' || src.filename.includes('_vi'))
                                ? t('knowledgeBadgeVI')
                                : t('knowledgeBadgeEN')}
                            </span>
                          </div>
                          {src.isCatalog && <div className="pl-5 mt-1 font-sans font-medium text-stone-600">
                            {src.title} · {src.rows.length} {isEN ? 'entries' : 'mục'}
                          </div>}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold border uppercase inline-block"
                            style={{
                              backgroundColor: '#FAF6EB',
                              color: '#252823',
                              borderColor: '#D3BF9C',
                            }}
                          >
                            {src.file_type || src.format || 'MD'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono text-[11px]" style={{ color: '#252823' }}>
                          {src.file_size_kb || 0} KB
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono text-[10px]" style={{ color: '#4E4A42' }}>
                          {src.isCatalog
                            ? (src.last_modified || '—')
                            : (formatSystemIsoDateTime(src.last_modified, systemTimezone) || src.last_modified || '—')}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-semibold border inline-flex items-center justify-center whitespace-nowrap"
                            style={{
                              backgroundColor: '#F2ECE1',
                              color: '#252823',
                              borderColor: '#D3BF9C',
                            }}
                          >
                            {t('knowledgeStatusAvailable')}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenSourceEditor(src, 'preview')}
                              className="px-2.5 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#FAF6EB] transition-all whitespace-nowrap"
                              style={{
                                backgroundColor: '#FFFFFF',
                                borderColor: '#D3BF9C',
                                color: '#252823',
                              }}
                            >
                              {t('knowledgeBtnView')}
                            </button>
                            {!src.readOnly && <button
                              type="button"
                              onClick={() => handleOpenSourceEditor(src, 'table')}
                              className="px-2.5 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#FAF6EB] transition-all whitespace-nowrap"
                              style={{
                                backgroundColor: '#FFFFFF',
                                borderColor: '#D3BF9C',
                                color: '#252823',
                              }}
                            >
                              {t('knowledgeBtnEdit')}
                            </button>}
                            {!src.isCatalog && <button
                              type="button"
                              onClick={() => handleDeleteSourceFile(src.filename)}
                              className="px-2.5 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#FAF6EB] hover:text-[#252823] transition-all whitespace-nowrap"
                              style={{
                                backgroundColor: '#FFFFFF',
                                borderColor: '#D3BF9C',
                                color: '#4E4A42',
                              }}
                              title={t('knowledgeDeleteFileTooltip')}
                            >
                              {t('knowledgeBtnDelete')}
                            </button>}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 2: KỊCH BẢN FAST-PATH (SCENARIOS TABLE)                        */}
      {/* =================================================================== */}
      {currentTab === 'scenarios' && (
        <div className="p-5 space-y-3.5">
          {/* SEARCH & CATEGORY FILTERS TOOLBAR */}
          <FilterBar search={
            <FilterSearch
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onClear={() => setSearchQuery('')}
              clearLabel={isEN ? 'Clear search' : 'Xóa từ khóa'}
              placeholder={t('knowledgeSearchScenarioPlaceholder')}
            />
          }>
            <FilterMultiChoices
              label={t('knowledgeLabelCategory')}
              allLabel={t('all')}
              values={categoryFilters}
              options={['facility', 'faq', 'greeting', 'service', 'chitchat'].map((cat) => ({
                value: cat,
                label: getCategoryLabel(cat, isEN),
              }))}
              onChange={setCategoryFilters}
            />
            <FilterButton active={fastPathOnly} onClick={() => setFastPathOnly(!fastPathOnly)}>
              {t('knowledgeFastPathOnly')}
            </FilterButton>
            {hasScenarioFilters && (
              <FilterClearButton onClick={handleClearScenarioFilters}>
                {isEN ? 'Clear filters' : 'Xóa bộ lọc'}
              </FilterClearButton>
            )}
          </FilterBar>

          {/* SCENARIOS TABLE */}
          <div
            className="rounded-xl border overflow-hidden shadow-none bg-white"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr
                    className="border-b text-[11px] font-semibold uppercase tracking-wider"
                    style={{
                      backgroundColor: '#F2ECE1',
                      borderColor: '#D3BF9C',
                      color: '#252823',
                    }}
                  >
                    <th className="py-2.5 px-4 w-52">{t('knowledgeColTitleCat')}</th>
                    <th className="py-2.5 px-3 w-64">{t('knowledgeColKeywords')}</th>
                    <th className="py-2.5 px-3">{t('knowledgeColResponses')}</th>
                    <th className="py-2.5 px-3 w-36 text-center">{t('knowledgeColAction')}</th>
                    <th className="py-2.5 px-3 w-32 text-center">{t('knowledgeColMechanism')}</th>
                    <th className="py-2.5 px-3 w-20 text-center">{t('knowledgeColPriority')}</th>
                    <th className="py-2.5 px-4 text-right w-28">{t('knowledgeColActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-xs" style={{ borderColor: '#E0D0B4' }}>
                  {displayScenarios.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-xs" style={{ color: '#4E4A42' }}>
                        {isLoadingScenarios ? t('knowledgeLoadingScenarios') : t('knowledgeEmptyScenarios')}
                      </td>
                    </tr>
                  ) : (
                    paginatedScenarios.map((item) => {
                      const catStyle = CATEGORY_MAP[item.category] || CATEGORY_MAP.faq;
                      const keywords = Array.isArray(item.match_keywords) ? item.match_keywords : [];
                      return (
                        <tr
                          key={item.id}
                          className="transition-colors hover:bg-[#FAF6EB]/40"
                          style={{ borderBottom: '1px solid #F2ECE1' }}
                        >
                          {/* Title & Category */}
                          <td className="py-2.5 px-4">
                            <div className="font-bold text-xs" style={{ color: '#252823' }}>
                              {item.title}
                            </div>
                            <div className="mt-1">
                              <span
                                className="px-2 py-0.5 rounded text-[10px] font-semibold border inline-block"
                                style={{
                                  backgroundColor: catStyle.bg,
                                  color: catStyle.text,
                                  borderColor: catStyle.border,
                                }}
                              >
                                {getCategoryLabel(item.category, isEN)}
                              </span>
                            </div>
                          </td>

                          {/* Match Keywords */}
                          <td className="py-2.5 px-3">
                            <div className="flex max-w-xs flex-wrap gap-1">
                              {keywords.slice(0, 4).map((kw, idx) => (
                                <span
                                  key={idx}
                                  title={kw}
                                  className="max-w-full truncate rounded border border-[#D3BF9C] bg-[#FAF6EB] px-1.5 py-0.5 font-mono text-[10px] text-[#252823]"
                                >
                                  {kw}
                                </span>
                              ))}
                              {keywords.length > 4 && (
                                <span className="text-[10px] font-semibold text-stone-500">
                                  {t('knowledgeMoreKeywords').replace('{count}', keywords.length - 4)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Responses */}
                          <td className="py-2.5 px-3">
                            <p className="line-clamp-2 text-stone-800 font-medium">
                              {item.response_vi}
                            </p>
                            {item.response_en && (
                              <p className="line-clamp-1 text-stone-500 text-[11px] italic mt-0.5">
                                EN: {item.response_en}
                              </p>
                            )}

                            {/* OFFLINE AUDIO STATUS & CONTROLS */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {/* VI Audio */}
                              {item.has_audio_vi ? (
                                <div className="inline-flex items-center gap-1">
                                  <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                                    <Check className="w-2.5 h-2.5 text-emerald-600" />
                                    <span>Audio VI</span>
                                  </span>
                                  {item.audio_url_vi && (
                                    <button
                                      type="button"
                                      onClick={() => handlePlayAudio(item.audio_url_vi)}
                                      className="p-1 rounded text-stone-600 hover:text-emerald-700 hover:bg-emerald-50 border border-[#E0D0B4] cursor-pointer transition-colors"
                                      title={isEN ? 'Play Vietnamese audio' : 'Nghe giọng Tiếng Việt'}
                                    >
                                      {playingAudioUrl === item.audio_url_vi ? (
                                        <Square className="w-2.5 h-2.5 text-red-500 fill-current" />
                                      ) : (
                                        <Play className="w-2.5 h-2.5 text-emerald-600 fill-current" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              ) : null}

                              {/* EN Audio */}
                              {item.response_en ? (
                                item.has_audio_en ? (
                                  <div className="inline-flex items-center gap-1">
                                    <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-sky-50 text-sky-700 border border-sky-200 inline-flex items-center gap-1">
                                      <Check className="w-2.5 h-2.5 text-sky-600" />
                                      <span>Audio EN</span>
                                    </span>
                                    {item.audio_url_en && (
                                      <button
                                        type="button"
                                        onClick={() => handlePlayAudio(item.audio_url_en)}
                                        className="p-1 rounded text-stone-600 hover:text-sky-700 hover:bg-sky-50 border border-[#E0D0B4] cursor-pointer transition-colors"
                                        title={isEN ? 'Play English audio (Jenny/Guy)' : 'Nghe giọng Tiếng Anh (Jenny/Guy)'}
                                      >
                                        {playingAudioUrl === item.audio_url_en ? (
                                          <Square className="w-2.5 h-2.5 text-red-500 fill-current" />
                                        ) : (
                                          <Play className="w-2.5 h-2.5 text-sky-600 fill-current" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                ) : null
                              ) : null}

                              {/* Generate button if either is missing */}
                              {(!item.has_audio_vi || (item.response_en && !item.has_audio_en)) && (
                                <button
                                  type="button"
                                  onClick={() => handleGenerateAudio(item.id)}
                                  disabled={generatingAudioId === item.id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9.5px] font-medium bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 cursor-pointer transition-colors"
                                  title={isEN ? 'Generate and save MP3 to backend folder' : 'Sinh file âm thanh vào folder backend'}
                                >
                                  {generatingAudioId === item.id ? (
                                    <RefreshCw className="w-2.5 h-2.5 animate-spin text-amber-600" />
                                  ) : (
                                    <Sparkles className="w-2.5 h-2.5 text-amber-600" />
                                  )}
                                  <span>{generatingAudioId === item.id ? (isEN ? 'Generating...' : 'Đang sinh...') : (isEN ? 'Generate Audio' : 'Sinh giọng Offline')}</span>
                                </button>
                              )}
                            </div>
                          </td>

                          {/* Action & Eye Expression */}
                          <td className="py-2.5 px-3 text-center">
                            <div className="flex flex-col items-center gap-1">
                              {item.action_type === 'show_map' ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3" />
                                  <span>{mapDestinations[item.action_payload?.destination_key]?.name || item.action_payload?.destination_key || t('knowledgeActionMap')}</span>
                                  {item.action_payload?.destination_key && !mapDestinations[item.action_payload.destination_key] && (
                                    <span className="text-red-600" title="Mã này không có trên Sơ đồ tầng (Floor Maps & QR) nên màn hình robot sẽ không mở bản đồ">· không có trên sơ đồ</span>
                                  )}
                                </span>
                              ) : item.action_type === 'call_reception' ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-50 text-purple-800 border border-purple-200 inline-flex items-center gap-1">
                                  <Video className="w-3 h-3" />
                                  <span>{t('knowledgeActionVideoCall')}</span>
                                </span>
                              ) : item.action_type === 'open_food_menu' ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-200 inline-flex items-center gap-1">
                                  <Utensils className="w-3 h-3" />
                                  <span>{t('knowledgeBadgeFoodMenu')}</span>
                                </span>
                              ) : item.action_type === 'open_room_service_menu' ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200 inline-flex items-center gap-1">
                                  <ConciergeBell className="w-3 h-3" />
                                  <span>{t('knowledgeBadgeRoomService')}</span>
                                </span>
                              ) : item.action_type === 'book_taxi' ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                                  <Car className="w-3 h-3" />
                                  <span>{t('knowledgeBadgeTaxi')}</span>
                                </span>
                              ) : null}

                              {/* Eye Expression Badge */}
                              {item.action_payload?.eye_expression && item.action_payload.eye_expression !== 'none' ? (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-stone-100 text-stone-700 border border-[#D3BF9C] inline-flex items-center gap-1">
                                  <span>{t('knowledgeEyesPrefix')}</span>
                                  <span>
                                    {item.action_payload.eye_expression === 'look_up' && t('knowledgeEyeLookUp')}
                                    {item.action_payload.eye_expression === 'look_left' && t('knowledgeEyeLookLeft')}
                                    {item.action_payload.eye_expression === 'look_right' && t('knowledgeEyeLookRight')}
                                    {item.action_payload.eye_expression === 'look_around' && t('knowledgeEyeLookAround')}
                                    {item.action_payload.eye_expression === 'happy' && t('knowledgeEyeHappy')}
                                    {item.action_payload.eye_expression === 'blush' && (isEN ? 'Blush / Shy' : 'Má hồng / Ngại ngùng')}
                                    {item.action_payload.eye_expression === 'wink' && (isEN ? 'Playful Wink' : 'Nháy mắt tinh nghịch')}
                                    {item.action_payload.eye_expression === 'musical' && (isEN ? 'Musical / Singing' : 'Hát / Nốt nhạc')}
                                    {item.action_payload.eye_expression === 'sparkle' && (isEN ? 'Sparkle / Excited' : 'Lấp lánh / Hào hứng')}
                                    {item.action_payload.eye_expression === 'curious' && (isEN ? 'Curious Tilt' : 'Nghiêng đầu tò mò')}
                                    {item.action_payload.eye_expression === 'attentive' && (isEN ? 'Attentive' : 'Chú tâm')}
                                    {item.action_payload.eye_expression === 'sad' && (isEN ? 'Empathy / Sad' : 'Đồng cảm / Buồn')}
                                  </span>
                                </span>
                              ) : !item.action_type || item.action_type === 'none' ? (
                                <span className="text-stone-500 text-[11px]">—</span>
                              ) : null}
                            </div>
                          </td>

                          {/* Fast-Path & Active */}
                          <td className="py-2.5 px-3 text-center">
                            <div className="flex flex-col items-center gap-1">
                              {item.is_fast_path ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-0.5">
                                  <Zap className="w-3 h-3" /> Fast &lt;1ms
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-stone-100 text-stone-600 border border-[#E0D0B4]">
                                  Standard RAG
                                </span>
                              )}
                              <span className={`text-[10px] font-bold ${item.is_active ? 'text-emerald-600' : 'text-stone-500'}`}>
                                {item.is_active ? t('knowledgeStatusActive') : t('knowledgeStatusInactive')}
                              </span>
                            </div>
                          </td>

                          {/* Priority */}
                          <td className="py-2.5 px-3 text-center font-mono font-bold text-stone-700">
                            {item.priority}
                          </td>

                          {/* Actions */}
                          <td className="py-2.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                onClick={() => handleOpenEditModal(item)}
                                className="p-1 rounded text-xs font-medium border cursor-pointer hover:bg-stone-100 transition-all"
                                style={{
                                  backgroundColor: '#FFFFFF',
                                  borderColor: '#D3BF9C',
                                  color: '#252823',
                                }}
                                title={t('knowledgeEditScenarioTooltip')}
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDeleteScenario(item.id, item.title)}
                                className="p-1 rounded text-xs font-medium border cursor-pointer hover:bg-red-50 hover:border-red-300 hover:text-red-700 transition-all"
                                style={{
                                  backgroundColor: '#FFFFFF',
                                  borderColor: '#D3BF9C',
                                  color: '#4E4A42',
                                }}
                                title={t('knowledgeDeleteScenarioTooltip')}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <Pagination
              currentPage={currentPage}
              totalItems={displayScenarios.length}
              pageSize={scenarioPageSize}
              onPageChange={setCurrentPage}
              itemName={t('knowledgeScenarioItemName')}
            />
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 3: CẤU HÌNH NHÂN DẠNG & GIỌNG ĐIỆU AI (AI PERSONA & VOICE)      */}
      {/* =================================================================== */}
      {currentTab === 'persona' && (
        <AdminKnowledgePersonaTab isEN={isEN} onShowToast={showNotification} />
      )}

      {/* =================================================================== */}
      {/* VIEW 4: SƠ ĐỒ TẦNG & CHỈ ĐƯỜNG QR (FLOOR MAPS & WAYFINDING)         */}
      {/* =================================================================== */}
      {currentTab === 'floor_maps' && (
        <AdminKnowledgeFloorMapTab onShowToast={showNotification} />
      )}

      {/* =================================================================== */}
      {/* MODAL 1: SOẠN THẢO & XEM TRƯỚC FILE MARKDOWN SOURCE                   */}
      {/* =================================================================== */}
      {editingSourceFile && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 animate-in fade-in">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingSourceFile.filename || t('knowledgeModalNewFileLabel')}
            className={`w-full rounded-2xl border p-5 space-y-3.5 shadow-2xl flex flex-col transition-all duration-200 ${
              isSourceModalMaximized
                ? 'fixed inset-3 z-50 h-[calc(100vh-24px)] max-h-none'
                : 'max-w-6xl max-h-[92vh]'
            }`}
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
            }}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between border-b pb-3 gap-3" style={{ borderColor: '#D3BF9C' }}>
              <div className="flex items-center gap-2.5 flex-1 min-w-0">
                {editingSourceFile.isNew ? (
                  <div className="flex-1 max-w-sm">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-600 mb-0.5">
                      {t('knowledgeModalNewFileLabel')}
                    </label>
                    <input
                      type="text"
                      value={newSourceFileName}
                      onChange={(e) => setNewSourceFileName(e.target.value)}
                      placeholder={t('knowledgeModalNewFilePlaceholder')}
                      className="w-full px-2.5 py-1 bg-white border rounded-lg text-xs font-mono font-bold text-stone-900 focus:outline-none shadow-2xs"
                      style={{ borderColor: '#D3BF9C' }}
                    />
                  </div>
                ) : (
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold truncate" style={{ color: '#252823' }}>
                        {editingSourceFile.readOnly
                          ? (isEN ? `View document · ${editingSourceFile.filename}` : `Xem tài liệu · ${editingSourceFile.filename}`)
                          : t('knowledgeModalEditFileTitle').replace('{filename}', editingSourceFile.filename)}
                      </h3>
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-sans font-medium border shrink-0"
                        style={{
                          backgroundColor: '#FAF6EB',
                          color: '#252823',
                          borderColor: '#D3BF9C',
                        }}
                      >
                        {(editingSourceFile.language === 'vi' || editingSourceFile.filename?.includes('_vi'))
                          ? t('knowledgeBadgeVI')
                          : t('knowledgeBadgeEN')}
                      </span>
                    </div>
                    <p className="text-[10px] truncate" style={{ color: '#4E4A42' }}>
                      {editingSourceFile.isCatalog
                        ? (editingSourceFile.readOnly
                            ? (isEN ? 'This document shows the robot’s current settings.' : 'Tài liệu hiển thị cấu hình hiện tại của robot.')
                            : t('knowledgeModalEditFileSub'))
                        : t('knowledgeModalEditFileSub')}
                    </p>
                  </div>
                )}
              </div>

              {/* Mode switch, Maximize & Close */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Quick Switch to Bilingual Counterpart */}
                {!editingSourceFile.isNew && !editingSourceFile.isCatalog && (
                  (() => {
                    const fname = editingSourceFile.filename;
                    const isVI = fname.includes('_vi');
                    let targetName = '';
                    if (isVI) {
                      targetName = fname.replace('_vi.md', '_en.md');
                      if (!sources.some(s => s.filename === targetName)) {
                        targetName = fname.replace('_vi.md', '_rag.md');
                      }
                    } else if (fname.includes('_en')) {
                      targetName = fname.replace('_en.md', '_vi.md');
                    } else if (fname.includes('_rag')) {
                      targetName = fname.replace('_rag.md', '_vi.md');
                    }
                    const targetFile = sources.find(s => s.filename === targetName);
                    if (!targetFile) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => handleOpenSourceEditor(targetFile, editorModeTab)}
                        className="px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#FAF6EB] flex items-center gap-1.5 transition-colors"
                        style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                        title={isVI ? t('knowledgeSwitchToPairEN') : t('knowledgeSwitchToPairVI')}
                      >
                        <Languages className="w-3.5 h-3.5" style={{ color: '#4E4A42' }} />
                        <span className="hidden sm:inline">
                          {isVI ? t('knowledgeSwitchToPairEN') : t('knowledgeSwitchToPairVI')}
                        </span>
                      </button>
                    );
                  })()
                )}

                <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg border" style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}>
                  <button
                    type="button"
                    onClick={() => setEditorModeTab('table')}
                    className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                      editorModeTab === 'table'
                        ? 'bg-[#9E8055] text-[#FAF6EB] shadow-xs'
                        : 'text-[#4E4A42] hover:text-[#252823]'
                    }`}
                  >
                    <TableIcon className="w-3.5 h-3.5" />
                    <span>{t('knowledgeModalTabTable')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorModeTab('edit')}
                    className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                      editorModeTab === 'edit'
                        ? 'bg-[#9E8055] text-[#FAF6EB] shadow-xs'
                        : 'text-[#4E4A42] hover:text-[#252823]'
                    }`}
                  >
                    <FileCode className="w-3.5 h-3.5" />
                    <span>{t('knowledgeModalTabEdit')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorModeTab('preview')}
                    className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                      editorModeTab === 'preview'
                        ? 'bg-[#9E8055] text-[#FAF6EB] shadow-xs'
                        : 'text-[#4E4A42] hover:text-[#252823]'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{t('knowledgeModalTabPreview')}</span>
                  </button>
                </div>

                {editingSourceFile.isCatalog && <button type="button"
                  onClick={handleDownloadCatalog}
                  title={isEN ? 'Download Markdown' : 'Tải file Markdown'}
                  aria-label={isEN ? 'Download Markdown' : 'Tải file Markdown'}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-500 hover:text-stone-900 cursor-pointer">
                  <Download className="w-4 h-4" />
                </button>}

                {/* Maximize Toggle */}
                <button
                  type="button"
                  onClick={() => setIsSourceModalMaximized(!isSourceModalMaximized)}
                  title={isSourceModalMaximized ? (isEN ? 'Restore size' : 'Thu nhỏ') : (isEN ? 'Maximize' : 'Phóng to toàn màn hình')}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-500 hover:text-stone-900 cursor-pointer transition-colors"
                >
                  {isSourceModalMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>

                {/* Close Button */}
                <button
                  type="button"
                  onClick={() => {
                    setEditingSourceFile(null);
                    setIsSourceModalMaximized(false);
                  }}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-500 hover:text-stone-900 cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Editor / Table / Preview Content Area */}
            <div className="flex-1 min-h-[min(380px,45vh)] overflow-hidden flex flex-col border rounded-xl p-3 bg-stone-50" style={{ borderColor: '#E0D0B4' }}>
              {editorModeTab === 'table' ? (
                <KnowledgeTableEditor
                  key={editingSourceFile.filename}
                  markdown={sourceMarkdownContent}
                  onChange={setSourceMarkdownContent}
                  isEN={isEN}
                  filename={editingSourceFile.filename}
                  lockedColumns={editingSourceFile.lockedColumns}
                  readOnly={editingSourceFile.readOnly || (editingSourceFile.isCatalog && isSavingSource)}
                />
              ) : editorModeTab === 'edit' ? (
                <textarea
                  value={sourceMarkdownContent}
                  onChange={(e) => setSourceMarkdownContent(e.target.value)}
                  readOnly={editingSourceFile.readOnly || (editingSourceFile.isCatalog && isSavingSource)}
                  aria-label={t('knowledgeModalTabEdit')}
                  placeholder={t('knowledgeModalPlaceholderMarkdown')}
                  className="w-full h-full min-h-[360px] font-mono text-xs p-3 bg-white border border-[#E0D0B4] rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all resize-y leading-relaxed text-stone-900"
                />
              ) : (
                <div className="flex-1 overflow-y-auto p-4 bg-white rounded-lg border border-[#E0D0B4] min-h-[360px] custom-scrollbar">
                  {renderMarkdownPreview(sourceMarkdownContent)}
                </div>
              )}
            </div>

            {sourceSaveError && <p role="alert" className="text-xs text-rose-800">{sourceSaveError}</p>}

            {/* Modal Footer */}
            <div className="pt-3 border-t flex flex-wrap gap-2 items-center justify-between" style={{ borderColor: '#E0D0B4' }}>
              <div className="text-[11px] text-stone-500">
                {t('knowledgeModalLengthCount')
                  .replace('{chars}', sourceMarkdownContent.length)
                  .replace('{lines}', sourceMarkdownContent.split('\n').length)}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingSourceFile(null)}
                  disabled={isSavingSource && editingSourceFile.isCatalog}
                  className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-stone-100 transition-colors cursor-pointer"
                  style={{ borderColor: '#D3BF9C', color: '#252823' }}
                >
                  {t('knowledgeModalBtnCancel')}
                </button>
                {!editingSourceFile.readOnly && <button
                  type="button"
                  onClick={handleSaveSourceMarkdown}
                  disabled={isSavingSource || (editingSourceFile.isCatalog && isSyncingCatalog)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
                  style={{
                    backgroundColor: '#252823',
                    color: '#FAF6EB',
                  }}
                >
                  {isSavingSource ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('knowledgeModalBtnSaving')}</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>{editingSourceFile.isCatalog
                        ? (isEN ? 'Save Changes' : 'Lưu thay đổi')
                        : editingSourceFile.isNew ? t('knowledgeModalBtnSaveNew') : t('knowledgeModalBtnSaveEdit')}</span>
                    </>
                  )}
                </button>}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 2: TẠO / SỬA KỊCH BẢN HỘI THOẠI                              */}
      {/* =================================================================== */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div
            className="w-full max-w-xl rounded-2xl border shadow-2xl p-5 space-y-4 animate-in zoom-in-95 max-h-[90vh] overflow-y-auto custom-scrollbar"
            style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: '#E0D0B4' }}>
              <h3 className="text-sm font-bold" style={{ color: '#252823' }}>
                {editingId ? t('knowledgeModalEditScenarioTitle') : t('knowledgeModalAddScenarioTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg hover:bg-black/5 cursor-pointer text-stone-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitModal} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {t('knowledgeLabelScenarioTitle')}
                </label>
                <input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  placeholder={t('knowledgePlaceholderScenarioTitle')}
                  className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 font-semibold focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                    {t('knowledgeLabelScenarioCategory')}
                  </label>
                  <select
                    value={formData.category}
                    onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 font-bold focus:outline-none cursor-pointer"
                  >
                    <option value="facility">{getCategoryLabel('facility', isEN)} (facility)</option>
                    <option value="faq">{getCategoryLabel('faq', isEN)} (faq)</option>
                    <option value="greeting">{getCategoryLabel('greeting', isEN)} (greeting)</option>
                    <option value="service">{getCategoryLabel('service', isEN)} (service)</option>
                    <option value="chitchat">{getCategoryLabel('chitchat', isEN)} (chitchat)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                    {t('knowledgeLabelPriorityRange')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={formData.priority}
                    onChange={(e) => setFormData({ ...formData, priority: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 font-bold focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="scenario-triggers" className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {t(formData.match_type === 'regex' ? 'knowledgeLabelRegexRules' : 'knowledgeLabelKeywords')}
                </label>
                {formData.match_type === 'regex' ? (
                  <textarea
                    id="scenario-triggers"
                    rows={4}
                    spellCheck={false}
                    value={formData.match_keywords}
                    onChange={(e) => setFormData({ ...formData, match_keywords: e.target.value })}
                    className="w-full rounded-lg border border-[#D3BF9C] bg-white px-3 py-2 font-mono text-[11px] text-stone-900"
                  />
                ) : (
                  <input
                    id="scenario-triggers"
                    type="text"
                    value={formData.match_keywords}
                    onChange={(e) => setFormData({ ...formData, match_keywords: e.target.value })}
                    placeholder={t('knowledgePlaceholderKeywords')}
                    className="w-full rounded-lg border border-[#D3BF9C] bg-white px-3 py-2 font-mono text-[11px] text-stone-900"
                  />
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {t('knowledgeLabelResponseVi')}
                </label>
                <textarea
                  required
                  rows={3}
                  value={formData.response_vi}
                  onChange={(e) => setFormData({ ...formData, response_vi: e.target.value })}
                  placeholder={t('knowledgePlaceholderResponseVi')}
                  className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 focus:outline-none leading-relaxed"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {t('knowledgeLabelResponseEn')}
                </label>
                <textarea
                  rows={2}
                  value={formData.response_en}
                  onChange={(e) => setFormData({ ...formData, response_en: e.target.value })}
                  placeholder={t('knowledgePlaceholderResponseEn')}
                  className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 focus:outline-none leading-relaxed text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                    {t('knowledgeLabelActionType')}
                  </label>
                  <select
                    value={formData.action_type}
                    onChange={(e) => setFormData({ ...formData, action_type: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 font-bold focus:outline-none cursor-pointer"
                  >
                    <option value="none">{t('knowledgeActionNone')}</option>
                    <option value="show_map">{t('knowledgeActionShowMap')}</option>
                    <option value="call_reception">{t('knowledgeActionCallReception')}</option>
                    <option value="open_food_menu">{t('knowledgeActionFoodMenu')}</option>
                    <option value="open_room_service_menu">{t('knowledgeActionRoomService')}</option>
                    <option value="book_taxi">{t('knowledgeActionBookTaxi')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                    {t('knowledgeLabelEyeExpression')}
                  </label>
                  <select
                    value={formData.eye_expression || 'none'}
                    onChange={(e) => setFormData({ ...formData, eye_expression: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 font-bold focus:outline-none cursor-pointer"
                  >
                    <option value="none">{t('knowledgeEyeNone')}</option>
                    <option value="look_up">{t('knowledgeEyeLookUp')}</option>
                    <option value="look_left">{t('knowledgeEyeLookLeft')}</option>
                    <option value="look_right">{t('knowledgeEyeLookRight')}</option>
                    <option value="look_around">{t('knowledgeEyeLookAround')}</option>
                    <option value="happy">{t('knowledgeEyeHappy')}</option>
                    <option value="blush">{isEN ? 'Blush / Cute' : 'Má hồng / Dễ thương'}</option>
                    <option value="wink">{isEN ? 'Playful Wink' : 'Nháy mắt tinh nghịch'}</option>
                    <option value="musical">{isEN ? 'Musical / Singing' : 'Hát / Lắc lư nhịp'}</option>
                    <option value="sparkle">{isEN ? 'Sparkle / Excited' : 'Mắt sao lấp lánh'}</option>
                    <option value="curious">{isEN ? 'Curious Head Tilt' : 'Nghiêng đầu tò mò'}</option>
                    <option value="attentive">{isEN ? 'Attentive / Focused' : 'Chú tâm / Lắng nghe'}</option>
                    <option value="sad">{isEN ? 'Empathy / Sad' : 'Đồng cảm / Buồn'}</option>
                  </select>
                </div>
              </div>

              {formData.action_type === 'show_map' && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                    {t('knowledgeLabelDestinationKey')}
                  </label>
                  <select
                    value={formData.destination_key}
                    onChange={(e) => setFormData({ ...formData, destination_key: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#D3BF9C] rounded-lg text-stone-900 text-[11px] focus:outline-none"
                  >
                    <option value="">— Chọn điểm đến trên Sơ đồ tầng —</option>
                    {formData.destination_key && !mapDestinations[formData.destination_key] && (
                      <option value={formData.destination_key}>{formData.destination_key} (không có trên sơ đồ)</option>
                    )}
                    {mapDestinationOptions.map((o) => (
                      <option key={o.id} value={o.id}>{o.label} ({o.id})</option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-stone-500">
                    Danh sách lấy từ Knowledge &amp; AI › Floor Maps &amp; Wayfinding. Điểm đến mới thêm ở đó sẽ tự có kịch bản "Chỉ đường" trong danh sách này.
                  </p>
                </div>
              )}

              <div className="flex items-center gap-6 pt-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.is_fast_path}
                    onChange={(e) => setFormData({ ...formData, is_fast_path: e.target.checked })}
                    className="w-4 h-4 rounded text-stone-900 accent-stone-900 cursor-pointer"
                  />
                  <span className="font-bold text-stone-800">{t('knowledgeLabelFastPathToggle')}</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.is_active}
                    onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
                    className="w-4 h-4 rounded text-stone-900 accent-stone-900 cursor-pointer"
                  />
                  <span className="font-bold text-stone-800">{t('knowledgeLabelActiveToggle')}</span>
                </label>
              </div>

              {/* Modal Actions */}
              <div className="pt-3 border-t flex items-center justify-end gap-2" style={{ borderColor: '#E0D0B4' }}>
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-gray-100 transition-colors cursor-pointer"
                  style={{ borderColor: '#D3BF9C', color: '#252823' }}
                >
                  {t('knowledgeModalBtnCancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  style={{
                    backgroundColor: '#252823',
                    color: '#FAF6EB',
                  }}
                >
                  {isSubmitting ? t('knowledgeBtnSavingScenario') : editingId ? t('knowledgeBtnSaveScenario') : t('knowledgeBtnCreateScenario')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 3: CÀI ĐẶT TỐC ĐỘ NÓI & GIỌNG AI                              */}
      {/* =================================================================== */}
      {isVoiceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div
            className="w-full max-w-md rounded-2xl border shadow-2xl p-5 space-y-4 animate-in zoom-in-95"
            style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: '#E0D0B4' }}>
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-100 flex items-center justify-center text-indigo-700">
                  <Volume2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold" style={{ color: '#252823' }}>
                    {t('knowledgeVoiceModalTitle')}
                  </h3>
                  <p className="text-[11px]" style={{ color: '#4E4A42' }}>
                    {t('knowledgeVoiceModalSub')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseVoiceModal}
                className="p-1 rounded-lg hover:bg-black/5 cursor-pointer text-stone-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              {/* Tốc độ đọc */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-stone-700">
                    {t('knowledgeVoiceRateLabel').replace('{rate}', tempRate)}
                  </label>
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                    {tempRate === 1.0 ? t('knowledgeVoiceRateNormal') : tempRate < 1.0 ? t('knowledgeVoiceRateSlow').replace('{rate}', tempRate) : t('knowledgeVoiceRateFast').replace('{rate}', tempRate)}
                  </span>
                </div>

                <div className="p-3 bg-white rounded-xl border space-y-3" style={{ borderColor: '#E0D0B4' }}>
                  <input
                    type="range"
                    min="0.5"
                    max="1.5"
                    step="0.05"
                    value={tempRate}
                    onChange={(e) => setTempRate(parseFloat(e.target.value))}
                    className="w-full accent-amber-600 cursor-pointer h-2 bg-stone-200 rounded-lg appearance-none"
                  />

                  <div className="grid grid-cols-5 gap-1 pt-1">
                    {[
                      { label: '0.75x', val: 0.75 },
                      { label: '0.85x', val: 0.85 },
                      { label: '1.0x', val: 1.0 },
                      { label: '1.15x', val: 1.15 },
                      { label: '1.25x', val: 1.25 },
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        onClick={() => setTempRate(opt.val)}
                        className={`py-1 text-[10px] font-bold rounded-lg border transition-all cursor-pointer ${
                          Math.abs(tempRate - opt.val) < 0.01
                            ? 'bg-amber-500 text-stone-950 border-amber-400 shadow-sm'
                            : 'bg-stone-50 hover:bg-stone-100 text-stone-700 border-[#E0D0B4]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Giọng đọc Tiếng Việt */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {isEN
                    ? `Vietnamese Voice (VieNeu-TTS · ${availableViVoices.length} voices)`
                    : `Giọng đọc Tiếng Việt (VieNeu-TTS · ${availableViVoices.length} giọng)`}
                </label>
                <div className="flex items-center gap-2">
                  <select
                    value={tempVoice}
                    onChange={(e) => setTempVoice(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 border rounded-xl text-xs outline-none cursor-pointer bg-white"
                    style={{ borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    {groupViVoicesByGender(availableViVoices, isEN).map((group) => (
                      <optgroup key={group.key} label={group.label}>
                        {group.options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {formatVoiceOptionLabel(option)}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => handleTestVoice('vi')}
                    className="px-2.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 flex items-center gap-1 cursor-pointer shrink-0"
                    title={isEN ? 'Test Vietnamese Voice' : 'Nghe thử giọng Việt'}
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Test VI</span>
                  </button>
                </div>
              </div>

              {/* Giọng đọc Tiếng Anh */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-700 mb-1">
                  {isEN ? 'English Voice (TTS)' : 'Giọng đọc Tiếng Anh'}
                </label>
                <div className="flex items-center gap-2">
                  <div
                    className="flex-1 px-3 py-2 border rounded-xl text-xs bg-white"
                    style={{ borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    {isEN ? 'Jenny · Female · Fixed (EdgeTTS)' : 'Jenny · Nữ · Cố định (EdgeTTS)'}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleTestVoice('en')}
                    className="px-2.5 py-2 rounded-xl text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 hover:bg-sky-100 flex items-center gap-1 cursor-pointer shrink-0"
                    title={isEN ? 'Test English Voice (Jenny)' : 'Nghe thử giọng Anh (Jenny)'}
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Test EN</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t flex items-center justify-end gap-2" style={{ borderColor: '#E0D0B4' }}>
              <button
                type="button"
                onClick={handleCloseVoiceModal}
                className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-gray-100 transition-colors cursor-pointer"
                style={{ borderColor: '#D3BF9C', color: '#252823' }}
              >
                {t('knowledgeModalBtnCancel')}
              </button>
              <button
                type="button"
                onClick={handleSaveVoiceSettings}
                disabled={isSavingVoice}
                className="px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
                style={{
                  backgroundColor: '#252823',
                  color: '#FAF6EB',
                }}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isSavingVoice ? t('knowledgeVoiceBtnSaving') : t('knowledgeVoiceBtnSave')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* CUSTOM IN-APP DELETE CONFIRMATION MODAL */}
      {/* ========================================================================= */}
      {deleteConfirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-md w-full border border-[#E0D0B4] shadow-2xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center text-red-600 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-stone-900 truncate">
                  {deleteConfirmTarget.type === 'file'
                    ? t('knowledgeConfirmDeleteFileTitle')
                    : t('knowledgeConfirmDeleteScenarioTitle')}
                </h3>
                <p className="text-xs text-stone-500 font-mono truncate">
                  {deleteConfirmTarget.title}
                </p>
              </div>
            </div>

            <p className="text-xs text-stone-600 leading-relaxed">
              {deleteConfirmTarget.type === 'file'
                ? t('knowledgeConfirmDeleteFileDesc').replace('{name}', deleteConfirmTarget.filename)
                : t('knowledgeConfirmDeleteScenarioDesc').replace('{title}', deleteConfirmTarget.title)}
            </p>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E8DCC6]">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeleteConfirmTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-stone-600 hover:bg-stone-100 border border-[#E0D0B4] transition-colors cursor-pointer"
              >
                {t('knowledgeBtnCancelDelete')}
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleExecuteConfirmDelete}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-red-600 hover:bg-red-700 transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
              >
                {isDeleting ? (
                  <span>{isEN ? 'Deleting...' : 'Đang xóa...'}</span>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('knowledgeBtnConfirmDelete')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MARKDOWN AUTHORING GUIDE FOR ROBOT AI MODAL */}
      {/* ========================================================================= */}
      {isShowMdGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col border border-[#E0D0B4] shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b flex items-center justify-between bg-stone-50 shrink-0" style={{ borderColor: '#E0D0B4' }}>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-700 shrink-0">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-stone-900 tracking-wide">
                    {t('knowledgeModalMdGuideTitle')}
                  </h3>
                  <p className="text-[11px] text-stone-500">
                    {isEN
                      ? 'How to organize hotel information for the robot'
                      : 'Cách trình bày thông tin khách sạn để robot dễ tra cứu'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsShowMdGuide(false)}
                className="p-1.5 rounded-lg text-stone-500 hover:text-stone-700 hover:bg-stone-200 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6 text-xs text-stone-700 leading-relaxed">
              {/* 1. Principle Card */}
              <div className="p-4 rounded-xl bg-blue-50/60 border border-blue-200 flex items-start gap-3">
                <Zap className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="font-bold text-blue-900 text-xs uppercase tracking-wide">
                    {isEN ? '1. Organize related information together' : '1. Gom thông tin liên quan theo từng mục'}
                  </h4>
                  <p className="text-blue-800 text-[11px]">
                    {isEN
                      ? 'Use one heading per service. Keep its location, opening hours and conditions in that section.'
                      : 'Dùng một tiêu đề cho mỗi dịch vụ. Ghi vị trí, giờ hoạt động và điều kiện sử dụng trong cùng mục.'}
                  </p>
                </div>
              </div>

              {/* 2. Five Essential Parts Grid */}
              <div className="space-y-2.5">
                <h4 className="font-bold text-stone-900 uppercase tracking-wider text-xs flex items-center gap-2">
                  <Layers className="w-4 h-4 text-indigo-600" />
                  <span>{isEN ? '2. The 5 Core Components of an Ideal Knowledge File' : '2. Năm Thành Phần Cốt Lõi Của Một File Tri Thức Chuẩn'}</span>
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl border border-[#E0D0B4] bg-stone-50 space-y-1.5">
                    <div className="font-bold text-stone-900 flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px]">1</span>
                      <span>YAML Frontmatter (Metadata)</span>
                    </div>
                    <p className="text-[11px] text-stone-600">
                      {isEN
                        ? 'Placed at line 1. Contains title, category, tags, and language: en/vi to trigger automatic language badges.'
                        : 'Đặt ở đầu file giữa 2 dòng ---. Chứa title, category, tags, và quan trọng nhất là language: vi hoặc en để hệ thống tự động gán badge.'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl border border-[#E0D0B4] bg-stone-50 space-y-1.5">
                    <div className="font-bold text-stone-900 flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px]">2</span>
                      <span>{isEN ? 'Header Hierarchy (#, ##, ###)' : 'Phân Cấp Tiêu Đề (#, ##, ###)'}</span>
                    </div>
                    <p className="text-[11px] text-stone-600">
                      {isEN
                        ? '1 H1 per file. Use ## for each facility/section. Aim for 50 - 300 words per section for optimal embedding retrieval.'
                        : 'Chỉ 1 tiêu đề # H1 cho toàn file. Dùng ## cho từng dịch vụ/khu vực. Mỗi mục nên chứa từ 50 - 300 từ đủ thông tin độc lập.'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl border border-[#E0D0B4] bg-stone-50 space-y-1.5">
                    <div className="font-bold text-stone-900 flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px]">3</span>
                      <span>{isEN ? 'Markdown Tables (| Col 1 | Col 2 |)' : 'Bảng Biểu Markdown (Tables)'}</span>
                    </div>
                    <p className="text-[11px] text-stone-600">
                      {isEN
                        ? 'Best for numerical data, operating hours, prices, and fast reference. Edit effortlessly with our Excel Table mode.'
                        : 'Tối ưu tuyệt đối cho AI tra cứu giờ mở cửa, chi phí, tầng và chỉ dẫn. Chỉnh sửa cực nhanh với chế độ Bảng Excel.'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl border border-[#E0D0B4] bg-stone-50 space-y-1.5">
                    <div className="font-bold text-stone-900 flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px]">4</span>
                      <span>{isEN ? 'Bilingual Suffixes (_vi.md & _en.md)' : 'Đuôi File Song Ngữ (_vi.md & _en.md)'}</span>
                    </div>
                    <p className="text-[11px] text-stone-600">
                      {isEN
                        ? 'Name files with _vi.md and _en.md to enable instant 1-click bilingual switching in the editor modal.'
                        : 'Đặt tên có đuôi _vi.md và _en.md để hệ thống tự động ghép cặp song ngữ và kích hoạt nút chuyển đổi nhanh trong Editor.'}
                    </p>
                  </div>
                </div>
              </div>

              {/* 3. Starter Template Code Block */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-stone-900 uppercase tracking-wider text-xs flex items-center gap-2">
                    <FileCode className="w-4 h-4 text-emerald-600" />
                    <span>{isEN ? '3. Standard Starter Markdown Template' : '3. Mẫu Khung Template Chuẩn Để Sao Chép'}</span>
                  </h4>
                  <button
                    type="button"
                    onClick={handleCopyStarterTemplate}
                    className="px-3 py-1 rounded-lg border text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 shadow-2xs"
                  >
                    {isTemplateCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>{t('knowledgeTemplateCopied')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>{t('knowledgeBtnCopyTemplate')}</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-stone-900 text-stone-200 font-mono text-[11px] overflow-x-auto leading-relaxed border border-stone-800">
{`---
title: Cẩm Nang Dịch Vụ & Tiện Nghi Khách Sạn
category: hotel_facilities
hotel: Aurora Grand Hotel
language: vi
tags: [gym, spa, ho_boi, nha_hang, bai_xe]
---

# CẨM NANG DỊCH VỤ & TIỆN NGHI KHÁCH SẠN

Tài liệu cung cấp thông tin tra cứu cho Robot Concierge và khách lưu trú.

---

## 1. HỒ BƠI VÔ CỰC (INFINITY POOL) — TẦNG 5

### Vị trí và Giờ hoạt động
- **Vị trí:** Sân thượng ngoài trời Tầng 5.
- **Giờ mở cửa:** Phục vụ hàng ngày từ **06:00 đến 22:00**.
- **Chi phí:** Hoàn toàn **MIỄN PHÍ** cho khách lưu trú.

### Các tiện ích miễn phí kèm theo
- Nước uống detox thảo mộc ướp lạnh tự do.
- Khăn tắm lớn và áo phao bơi đa kích cỡ.

---

## 2. BẢNG TRA CỨU TIỆN ÍCH TỔNG HỢP

| Tên Dịch Vụ | Vị Trí | Giờ Phục Vụ | Chi Phí |
|---|---|---|---|
| Hồ Bơi Vô Cực | Tầng 5 | 06:00 - 22:00 | Miễn phí |
| Phòng Tập Gym | Tầng 5 | Mở cửa 24/7 | Miễn phí |
| Gọi Món Tận Phòng 24/7 | Tầng 2 (Bếp Trung Tâm) | Mở 24/7 | Theo thực đơn Room Service |

---

## 3. KỊCH BẢN ĐỐI THOẠI HỎI ĐÁP MẪU CHO ROBOT

1. **Khách hỏi:** "Hồ bơi khách sạn ở đâu và có nước uống không?"
   - **Robot trả lời:** "Dạ hồ bơi vô cực nằm tại Tầng 5, mở cửa từ 6 giờ sáng đến 22 giờ tối. Khách sạn có chuẩn bị sẵn nước uống detox thảo mộc và khăn tắm miễn phí cho quý khách ạ!"
`}
                </pre>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-3 border-t bg-stone-50 flex items-center justify-end shrink-0" style={{ borderColor: '#E0D0B4' }}>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyStarterTemplate}
                  className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-stone-100 flex items-center gap-1.5 bg-white text-stone-700 border-[#D3BF9C]"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{t('knowledgeBtnCopyTemplate')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsShowMdGuide(false)}
                  className="px-4 py-1.5 rounded-lg text-xs font-bold text-white bg-[#9E8055] hover:bg-[#86693F] transition-colors cursor-pointer"
                >
                  {isEN ? 'Close Guide' : 'Đóng Hướng Dẫn'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
