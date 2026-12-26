import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, ChevronDown, ChevronUp, Eraser, History, Loader2, Plus, Save, Sparkles, StickyNote, Trash2, Wifi, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useAuth } from '@/hooks/useAuth';
import { isSupabaseConfigured, supabase } from '@/integrations/supabase/client';
import { verifyInstalledPlugins } from '@/lib/storePlugins';

const CANVAS_WIDTH = 1200;
const CANVAS_HEIGHT = 700;
const OLLAMA_URL = 'http://localhost:11434/api/chat';
const IMAGE_ANALYSIS_PROMPT = 'Görseldeki el yazısını mümkün olduğunca doğru şekilde yazıya çevir. Sadece okunabilen metni, satır düzenini koruyarak döndür; okunmayan bölümleri tahmin etme.';

interface SavedNote {
  id: string;
  title: string;
  content: string;
  drawing_data: string | null;
  subject: string | null;
  created_at: string;
  updated_at: string;
}

const stripDrawingMarkdown = (content: string) => content
  .replace(/\n\n!\[Tre-Not çizimi]\(data:image\/png;base64,[^)]+\)\s*$/, '')
  .replace(/!\[Tre-Not çizimi]\(data:image\/png;base64,[^)]+\)\s*$/, '');

const readImageAsDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === 'string'
    ? resolve(reader.result)
    : reject(new Error('Görsel okunamadı.'));
  reader.onerror = () => reject(new Error('Görsel okunamadı.'));
  reader.readAsDataURL(file);
});

const compressImage = async (file: File): Promise<string> => {
  if (!file.type.startsWith('image/')) throw new Error('Lütfen bir görsel dosyası seçin.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Görsel boyutu 20 MB sınırını aşıyor.');
  const source = await readImageAsDataUrl(file);
  const image = new Image();
  image.src = source;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Görsel çözümlenemedi.'));
  });

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Görsel sıkıştırma başlatılamadı.');
  for (const maxSide of [1400, 1100, 850, 650]) {
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.72, 0.55, 0.4]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length < 95_000) return dataUrl;
    }
  }
  throw new Error('Görsel analiz için küçültülemedi. Daha küçük bir görsel seçin.');
};

const getOllamaReply = async (model: string, content: string, image?: string) => {
  const response = await fetch(OLLAMA_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      messages: [{
        role: 'user',
        content,
        ...(image ? { images: [image.split(',')[1]] } : {}),
      }],
    }),
  });
  if (!response.ok) throw new Error(`Ollama yanıt vermedi (HTTP ${response.status}).`);
  const result: { message?: { content?: string }; error?: string } = await response.json();
  if (result.error) throw new Error(result.error);
  const answer = result.message?.content?.trim();
  if (!answer) throw new Error('Ollama boş yanıt verdi.');
  return answer;
};

const TreNotPage = () => {
  const { user } = useAuth();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const drawingRef = useRef(false);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<'text' | 'drawing'>('text');
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [color, setColor] = useState('#172554');
  const [ollamaModel, setOllamaModel] = useState('llama3.2');
  const [online, setOnline] = useState(navigator.onLine);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [drawingData, setDrawingData] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [savedNotes, setSavedNotes] = useState<SavedNote[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);

  useEffect(() => {
    const updateOnlineStatus = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);

  const loadHistory = useCallback(async () => {
    if (!isSupabaseConfigured || !user) return;
    setHistoryLoading(true);
    try {
      const { data, error } = await supabase
        .from('notes')
        .select('id,title,content,drawing_data,subject,created_at,updated_at')
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })
        .limit(30);
      if (error) throw error;
      setSavedNotes((data ?? []) as SavedNote[]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Not geçmişi yüklenemedi.');
    } finally {
      setHistoryLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) void loadHistory();
  }, [loadHistory, user]);

  useEffect(() => {
    if (mode !== 'drawing' || !drawingData || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const context = canvas.getContext('2d');
    if (!context) return;
    const image = new Image();
    image.onload = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    };
    image.src = drawingData;
  }, [mode, drawingData]);

  const getCanvasPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const startDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const context = canvas.getContext('2d');
    if (!context) return;
    canvas.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    const { x, y } = getCanvasPoint(event);
    context.beginPath();
    context.moveTo(x, y);
    context.strokeStyle = tool === 'eraser' ? 'rgba(0,0,0,1)' : color;
    context.lineWidth = tool === 'eraser' ? 36 : 5;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    context.lineTo(x + 0.01, y + 0.01);
    context.stroke();
  };

  const continueDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const context = event.currentTarget.getContext('2d');
    if (!context) return;
    const { x, y } = getCanvasPoint(event);
    context.lineTo(x, y);
    context.stroke();
  };

  const stopDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    drawingRef.current = false;
    setDrawingData(event.currentTarget.toDataURL('image/png'));
  };

  const clearDrawing = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setDrawingData(null);
  };

  const saveDrawingPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    setDrawingData(dataUrl);
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${title.trim() || 'tre-not-cizim'}.png`;
    link.click();
    toast.success('Çizim PNG olarak indirildi ve nota eklendi.');
  };

  const startNewNote = () => {
    setSelectedNoteId(null);
    setTitle('');
    setSubject('');
    setContent('');
    setDrawingData(null);
    setAnalysis('');
    setMode('text');
    clearDrawing();
  };

  const openSavedNote = (note: SavedNote) => {
    setSelectedNoteId(note.id);
    setTitle(note.title === 'Başlıksız not' ? '' : note.title);
    setSubject(note.subject ?? '');
    setContent(stripDrawingMarkdown(note.content));
    setDrawingData(note.drawing_data);
    setAnalysis('');
    setMode(note.drawing_data ? 'drawing' : 'text');
  };

  const deleteSavedNote = async (note: SavedNote) => {
    if (!window.confirm(`"${note.title}" notunu silmek istiyor musunuz?`)) return;
    if (!user) {
      toast.error('Not silmek için oturum açın.');
      return;
    }
    try {
      const { error } = await supabase.from('notes').delete().eq('id', note.id).eq('user_id', user.id);
      if (error) throw error;
      setSavedNotes((current) => current.filter((item) => item.id !== note.id));
      if (selectedNoteId === note.id) startNewNote();
      toast.success('Not silindi.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Not silinemedi.');
    }
  };

  const saveNote = async () => {
    if (!isSupabaseConfigured) {
      toast.error('Notları kaydetmek için Supabase bağlantısı yapılandırılmalı.');
      return;
    }
    if (!user) {
      toast.error('Not kaydetmek için oturum açın.');
      return;
    }
    const noteTitle = title.trim();
    const noteContent = content.trim();
    if (!noteTitle && !noteContent && !drawingData) {
      toast.error('Kaydetmeden önce başlık, metin veya çizim ekleyin.');
      return;
    }
    const savedDrawing = drawingData ?? (
      mode === 'drawing' && canvasRef.current
        ? canvasRef.current.toDataURL('image/png')
        : null
    );
    const fullContent = savedDrawing
      ? `${noteContent}${noteContent ? '\n\n' : ''}![Tre-Not çizimi](${savedDrawing})`
      : noteContent;
    setSaving(true);
    try {
      const noteValues = {
        user_id: user.id,
        title: noteTitle || 'Başlıksız not',
        content: fullContent,
        drawing_data: savedDrawing,
        subject: subject.trim() || null,
      };
      let error: { message: string } | null = null;
      if (selectedNoteId) {
        const result = await supabase
          .from('notes')
          .update(noteValues)
          .eq('id', selectedNoteId)
          .eq('user_id', user.id);
        error = result.error;
      } else {
        const result = await supabase
          .from('notes')
          .insert(noteValues)
          .select('id')
          .single();
        error = result.error;
        if (!error && result.data) setSelectedNoteId(result.data.id);
      }
      if (error) throw error;
      setDrawingData(savedDrawing);
      await loadHistory();
      toast.success(selectedNoteId ? 'Not güncellendi.' : 'Not Supabase’e kaydedildi.');
    } catch (error) {
      console.error('Tre-Not kaydedilemedi:', error);
      toast.error(error instanceof Error ? error.message : 'Not kaydedilemedi.');
    } finally {
      setSaving(false);
    }
  };

  const scanHandwriting = async (file: File) => {
    setScanning(true);
    try {
      const image = await compressImage(file);
      let recognizedText: string;
      if (online) {
        if (!(await verifyInstalledPlugins()).includes('tre-goz')) {
          throw new Error('Tre-Göz eklentisini önce Tre Mağaza’dan etkinleştirin.');
        }
        if (!import.meta.env.VITE_SUPABASE_URL) throw new Error('Tre-Göz bağlantısı yapılandırılmamış.');
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error('Tre-Göz ile taramak için oturum açın.');
        const apiKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;
        if (!apiKey) throw new Error('Tre-Göz bağlantı anahtarı yapılandırılmamış.');
        const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/analyze-image`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: apiKey,
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ imageUrl: image, prompt: IMAGE_ANALYSIS_PROMPT }),
        });
        if (!response.ok) throw new Error(`Tre-Göz analizi başarısız (HTTP ${response.status}).`);
        const result: { analysis?: string; error?: string } = await response.json();
        if (result.error) throw new Error(result.error);
        recognizedText = result.analysis?.trim() ?? '';
      } else {
        recognizedText = await getOllamaReply(ollamaModel.trim(), IMAGE_ANALYSIS_PROMPT, image);
      }
      if (!recognizedText) throw new Error('Görselden okunabilir metin çıkarılamadı.');
      setContent((current) => current ? `${current}\n${recognizedText}` : recognizedText);
      toast.success(online ? 'El yazısı Tre-Göz ile nota eklendi.' : 'El yazısı yerel Ollama modeliyle nota eklendi.');
    } catch (error) {
      toast.error(error instanceof Error
        ? `${error.message}${!online ? ' Ollama’da görsel destekli bir model (ör. llava) kullanın.' : ''}`
        : 'Görsel taranamadı.');
    } finally {
      setScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const analyzeNote = async () => {
    if (!content.trim()) {
      toast.error('Önce analiz edilecek bir not yazın.');
      return;
    }
    if (!ollamaModel.trim()) {
      toast.error('Ollama model adını girin.');
      return;
    }
    setAnalyzing(true);
    setAnalysis('');
    try {
      const result = await getOllamaReply(
        ollamaModel.trim(),
        `Notu analiz et, kısa bir özet ve uygulanabilir ana noktaları Türkçe ver:\n\n${content.trim()}`,
      );
      setAnalysis(result);
    } catch (error) {
      toast.error(error instanceof Error
        ? `${error.message} Ollama’nın çalıştığını ve ${ollamaModel.trim()} modelinin yüklü olduğunu kontrol edin.`
        : 'Not analiz edilemedi.');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <main className="dark flex min-h-[100dvh] flex-col bg-slate-950 text-slate-100">
      <header className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-3 sm:px-6">
        <Link to="/store" aria-label="Mağazaya dön" className="rounded-full border border-white/10 p-2 text-slate-300 hover:bg-white/10">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <StickyNote className="h-6 w-6 text-amber-300" />
        <div className="mr-auto">
          <h1 className="text-xl font-bold tracking-tight">Tre-Not</h1>
          <p className="text-xs text-slate-400">Yaz, çiz, tara ve notlarını sakla.</p>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ${online ? 'bg-emerald-400/10 text-emerald-300' : 'bg-amber-400/10 text-amber-300'}`}>
          {online ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
          {online ? 'Çevrimiçi' : 'Çevrimdışı'}
        </span>
        <Button variant="outline" onClick={startNewNote} className="gap-2">
          <Plus className="h-4 w-4" />
          Yeni
        </Button>
        <Button onClick={() => void saveNote()} disabled={saving} className="gap-2">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Kaydet
        </Button>
      </header>

      <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
        <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
          <div className="overflow-hidden rounded-xl border border-white/10 bg-slate-900/50">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-slate-200 hover:bg-white/5"
              >
                <History className="h-4 w-4 text-amber-300" />
                <span className="flex-1">Kaydedilen Notlar</span>
                <span className="text-xs text-slate-400">{savedNotes.length}</span>
                {historyOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="border-t border-white/10 p-2">
                {historyLoading ? (
                  <div className="flex items-center gap-2 px-2 py-3 text-xs text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Geçmiş yükleniyor...
                  </div>
                ) : savedNotes.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-slate-400">Henüz kaydedilmiş not yok.</p>
                ) : (
                  <div className="grid max-h-56 gap-2 overflow-y-auto">
                    {savedNotes.map((note) => (
                      <div
                        key={note.id}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${selectedNoteId === note.id ? 'border-amber-300/40 bg-amber-300/10' : 'border-white/10 bg-slate-950/40'}`}
                      >
                        <button
                          type="button"
                          onClick={() => openSavedNote(note)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block truncate text-sm font-medium text-slate-100">{note.title}</span>
                          <span className="mt-0.5 block truncate text-xs text-slate-400">
                            {note.subject ? `${note.subject} · ` : ''}
                            {new Date(note.updated_at).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0 text-slate-400 hover:text-red-300"
                          aria-label={`${note.title} notasını sil`}
                          onClick={() => void deleteSavedNote(note)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(180px,0.35fr)]">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Not başlığı"
            aria-label="Not başlığı"
            className="h-12 border-white/10 bg-slate-900 text-lg font-semibold placeholder:text-slate-500"
          />
          <Input
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="Konu (isteğe bağlı)"
            aria-label="Not konusu"
            className="h-12 border-white/10 bg-slate-900 placeholder:text-slate-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-slate-900/70 p-2">
          <Button variant={mode === 'text' ? 'default' : 'ghost'} onClick={() => setMode('text')}>Yazı Modu</Button>
          <Button variant={mode === 'drawing' ? 'default' : 'ghost'} onClick={() => setMode('drawing')}>Çizim Modu</Button>
          <span className="mx-1 hidden h-7 border-l border-white/10 sm:block" />
          {mode === 'drawing' && (
            <>
              <Button variant={tool === 'pen' ? 'secondary' : 'ghost'} size="sm" onClick={() => setTool('pen')}>Kalem</Button>
              <label className="flex h-9 items-center gap-2 rounded-md px-2 text-sm text-slate-300">
                Renk
                <input aria-label="Kalem rengi" type="color" value={color} onChange={(event) => { setColor(event.target.value); setTool('pen'); }} className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0" />
              </label>
              <Button variant={tool === 'eraser' ? 'secondary' : 'ghost'} size="sm" onClick={() => setTool('eraser')}><Eraser className="mr-1 h-4 w-4" />Silgi</Button>
              <Button variant="ghost" size="sm" onClick={clearDrawing}><Trash2 className="mr-1 h-4 w-4" />Temizle</Button>
              <Button variant="outline" size="sm" onClick={saveDrawingPng}>PNG indir</Button>
            </>
          )}
          <span className="flex-1" />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            aria-label="El yazısı görseli seç"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void scanHandwriting(file);
            }}
          />
          <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} disabled={scanning} className="gap-2">
            {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
            Tre-Göz ile Tara
          </Button>
        </div>

        {mode === 'text' ? (
          <Textarea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Notunuzu buraya yazın..."
            aria-label="Not içeriği"
            className="min-h-[48dvh] flex-1 resize-y border-white/10 bg-slate-900/60 p-5 text-base leading-7 text-slate-100 placeholder:text-slate-500 focus-visible:ring-amber-300 sm:min-h-[55dvh] sm:p-7"
          />
        ) : (
          <div className="relative min-h-[48dvh] flex-1 overflow-hidden rounded-xl border border-white/15 bg-white sm:min-h-[55dvh]">
            <canvas
              ref={canvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              aria-label="Çizim alanı"
              onPointerDown={startDrawing}
              onPointerMove={continueDrawing}
              onPointerUp={stopDrawing}
              onPointerCancel={stopDrawing}
              onPointerLeave={stopDrawing}
              className="absolute inset-0 h-full w-full touch-none"
            />
            <span className="pointer-events-none absolute bottom-2 right-3 text-xs text-slate-400">Çiziminiz bu nota eklenecek.</span>
          </div>
        )}

        <section className="grid gap-3 rounded-xl border border-white/10 bg-slate-900/50 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <label className="text-sm text-slate-300">
            Yerel Ollama modeli
            <Input value={ollamaModel} onChange={(event) => setOllamaModel(event.target.value)} placeholder="llama3.2" className="mt-1 border-white/10 bg-slate-950" />
          </label>
          <Button variant="secondary" onClick={() => void analyzeNote()} disabled={analyzing} className="gap-2">
            {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Notu Ollama ile analiz et
          </Button>
          {analysis && <p className="whitespace-pre-wrap text-sm leading-6 text-slate-200 sm:col-span-2">{analysis}</p>}
        </section>
      </div>
    </main>
  );
};

export default TreNotPage;
