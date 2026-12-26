# ⚡ Tre AI — Akıllı Yapay Zeka Asistanı

> **Tre Geliştirme Ekibi** tarafından geliştirilen **Tre**; kişiselleştirilmiş hafıza, gerçek zamanlı duygu analizi, canlı kamera/ekran işleme ve geniş dosya üretimi yeteneklerine sahip yeni nesil bir yapay zeka ekosistemidir.

---


## 🚀 Projenin Hikayesi

Tre, günümüzdeki yapay zeka modellerinin yetersiz veya eksik olduğunu fark eden 16 yaşındaki bir gencin, "en iyi yapay zekaya ulaşma" fikrinin bir ürünüdür. Mevcut asistanların sadece anlık sorulara cevap verdiğini, kullanıcıyı gerçekten tanımadığını ve etkileşim sürekliliği sağlamadığını gözlemleyen bu genç, kendi vizyonunu kodlamaya karar verdi. Tre; bu arayışın, "acaba daha iyisini yapabilir miyim?" hissinin ve sıfırdan kendi altyapısını kurma kararlılığının bir sonucudur


----


### 🌟 Öne Çıkan Özellikler ve Modeller 

* 🧠 **Kişisel Hafıza & Duygu Analizi:** Tüm sohbetlerden öğrenir, tercihlerinizi hatırlar ve ruh halinize göre tonda uyum sağlar.
* 🎭 **6 Farklı Kişilik & Düşünme Modları:** Arkadaş Canlısı, Profesyonel, Eğlenceli, Bilge, Yaratıcı ve Ayna modları; Hızlı ve Derin düşünme seçenekleri.
* 👁️‍🗨️ **Canlı Analiz & Multimodal Görüş:** 
  * Canlı kamera ve ekran paylaşımı analizi (kareler işlendikten sonra anında silinir).
  * Görsel/GIF üretimi, görsel, PDF ve video analizi.
  * 70+ formatta belge okuma, özetleme ve soru-cevap.
* 🎙️ **Sesli Etkileşim & Uyandırma Sözcüğü:** 
  * Yerel çalışan **"Hey Tre"** uyandırma sözcüğü ile eller serbest kullanım.
  * Tam ekran sesli mod ve ElevenLabs (TTS) entegrasyonu.
* 🛠️ **Dosya Üretimi & Dışa Aktarma:** 
  * APK, ISO, PPTX ve ses dosyası oluşturma.
  * Sohbet geçmişini istemci tarafında (lokal) PDF olarak dışa aktarma.
* 🌐 **Entegrasyon & Erişilebilirlik:** 
  * Google (Gmail/Drive) hesap bağlantıları ve web arama/kaynak gösterimi.
  * 114 dil desteği, web push bildirimleri ile hatırlatıcı kurma.
  * Yüksek kontrast, yazı ölçeği ve animasyon azaltma seçenekleri.
* 🔨 **TreForge:** CORS erişimi olan web sayfalarını veya GitHub depolarını tarayıcıda işler; çok dilli yerel embedding’leri IndexedDB’de saklar ve soruları cihazdaki yerel modelle yanıtlar.
* 🎛️ **Trejen:** Tarayıcı içi Web Audio müzik stüdyosu; kanal rack, piyano rulosu, mikser, çalma listesi, WAV dışa aktarma ve projeyi yerel düzenleyen Tre asistanı sunar.

### Trejen stüdyosu

Tre Mağazası'ndan **Trejen**'i etkinleştirerek 16 adımlı davul/synth kanalları oluşturun, piyano rulosuna notalar yerleştirin ve miks ayarlarını düzenleyin. Tre; yerel kural tabanlı komutlarla melodi, ritim ve akor önerileri oluşturabilir veya bas kanalını ayarlayabilir. Sesler Web Audio API ile cihazda sentezlenir, proje tarayıcının yerel depolamasına kaydedilir ve aranjman WAV olarak dışa aktarılabilir. Sunucuya ses veya proje gönderilmez.

### Tre-Göz görsel analizi

Tre Mağazası'ndan **Tre-Göz**'ü etkinleştirip sohbet kutusunun `+` menüsünden açın. Görseller OCR ön işleminden geçirilmeden doğrudan vision destekli modele gönderilir; eklentiyi devre dışı bıraktığınızda `+` menüsünden kaldırılır ve görsel analiz isteği yapılmaz.

### Yerel Motor

Tre Mağazası'ndan **Yerel Motor**'u etkinleştirerek sohbeti cihazınızda çalıştırın. PWA sürümü, WebGPU destekli tarayıcıda yaklaşık 2,2 GB Qwen3 4B modelini tarayıcı içinde indirip IndexedDB önbelleğinde saklar; masaüstü süreç veya Ollama gerekmez. İlk indirme için internet bağlantısı, sohbet için WebGPU desteği gerekir. Electron masaüstü paketi mevcutsa daha büyük GGUF modeli ve llama-server kullanılır.


## Teknolojiler

- React + TypeScript
- Tailwind CSS
- Shadcn UI
- Supabase (Veritabanı & Edge Functions)
- Google Gemini AI
- Transformers.js (TreForge için tarayıcı içi embedding)
- ElevenLabs TTS

# ⚙️ Kurulum ve Çalıştırma

Projeyi kendi bilgisayarınızda çalıştırmak için:

1. Depoyu klonlayın: `git clone https://github.com/Harikabey/tre-ai.git`
2. Bağımlılıkları yükleyin: `npm install`
3. Çevre değişkenlerini ayarlayın (Supabase URL ve API Anahtarları için `.env` dosyası oluşturun).
4. Geliştirme sunucusunu başlatın: `npm run dev`
```

## TreOS yerel köprüsü

TreOS, yerel MCP proxy'sine `https://127.0.0.1:8765/mcp` adresinden bağlanır. Köprü, ilk çalıştırmada kullanıcı ana dizinindeki `.treos/` altında self-signed sertifika üretir; Rigout'u ayrı `8766` portunda çalıştırır ve `/healthz` uç noktasından durum bildirir. İlk bağlantıdan önce `https://127.0.0.1:8765/healthz` adresini aynı tarayıcıda açıp sertifika uyarısını onaylayın.

Windows EXE'sini oluşturmak için Python 3.10+ yüklü bir Windows bilgisayarda depo kökündeki `build.bat` dosyasını çalıştırın. Betik Rigout, cryptography ve PyInstaller'ı kurar, `TreOS-Bridge.exe` dosyasını üretip `public/treos-bridge` klasörüne kopyalar. EXE'nin Vercel'den indirilebilmesi için bu dosyayı depoya ekleyip uygulamayı yeniden dağıtın. EXE bulunmuyorsa TreOS kartı kaynak betiklerini ve Windows başlatıcısını sunar.

Proxy CORS'u `https://tre-ai-app.vercel.app` ve yerel geliştirme kaynaklarıyla sınırlar; tüm sitelere açık wildcard CORS kullanmaz. Başka bir dağıtım kaynağı için başlatıcı çalışırken tam HTTPS origin'ini girin veya `TREOS_ALLOWED_ORIGINS` ortam değişkenini ayarlayın. `rigout-config.json` erişim token'ı içerdiğinden dosyayı gizli tutun.

## Lisans

© 2026 Tre Geliştirme Ekibi. Tüm hakları saklıdır.
