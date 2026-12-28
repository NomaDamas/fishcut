// Capability ids. A capability is an interface; its TypeScript shape lives next to the code that uses it
// (speech/types.ts for TextToSpeech and Alignment). New capabilities add an id here and their own interface
// file; nothing else changes. "visual_stage3d" is VisualStage3d (visual/types.ts), served by Blender + Unity.
// "visual_composition" is VisualComposition (visual/composition.ts), served by the pinned HyperFrames CLI.
// "visual_manim" is VisualManim (visual/manim.ts), served by the ManimGL runner (packages/core/providers/visual/manim).
// "reference_analysis" is ReferenceAnalysis (reference/types.ts): 편집점 and 전사 of a reference video.
// "reference_download" is ReferenceDownload (reference/download.ts): a link's video and its source facts, via yt-dlp.
// "music_recognition" is MusicRecognition (music/types.ts), served by shazamio.
// "image_generation" is ImageGeneration (image/types.ts): a prompt to one image file, served by the OpenRouter and Gemini APIs, ComfyUI, Codex and Grok.
// "video_restyle" is VideoRestyle (video/restyle.ts): AI 화풍, a video redrawn in another look; no provider yet.
// "background_removal" is BackgroundRemoval (video/background-removal.ts): 자동 배경 제거, served by macOS Vision.
// "video_ai_edit" is VideoAiEdit (video/ai-edit.ts): AI 영상 편집 (AI 삭제, 재조명, 인물 보정, ...); no provider yet.
// "translation" is Translation (translation/types.ts): lines of text into another language (glossary 번역); no default provider.
// "reference_separation" is ReferenceSeparation (reference/separation.ts): 소리 분리 of a reference into 말소리 and 배경음.
// "font_recognition" is FontRecognition (font/types.ts): 폰트 식별, font candidates for the lettering in a still, served by the WhatFontIs API.
// "audio_search" is AudioSearch (audio/search.ts): 소리 검색, free online sound sources searched and fetched with a 출처 기록.
// "visual_search" is VisualSearch (visual-search/search.ts): 사진과 영상 검색, free photo, illustration and video sources, same rules.
// "audio_embedding" is AudioEmbedding (audio/embedding.ts): 소리 묘사, sounds and sentences in one embedding space, served by CLAP.
// "original_song_resolution" is OriginalSongResolution (reference/bgm-types.ts): which recording a reference's music is, served by MusicBrainz.
// "original_song_audio" is OriginalSongAudio (reference/bgm-types.ts): that recording's audio, searched and downloaded with yt-dlp.
// "reference_bgm_alignment" is ReferenceBgmAlignment (reference/bgm-types.ts): where the reference's sound sits in the song (원곡 구간).
export const CAPABILITIES = {
	musicGeneration: "music_generation",
	soundEffectGeneration: "sound_effect_generation",
	textToSpeech: "text_to_speech",
	alignment: "alignment",
	visualStage3d: "visual_stage3d",
	visualComposition: "visual_composition",
	visualManim: "visual_manim",
	referenceAnalysis: "reference_analysis",
	referenceDownload: "reference_download",
	referenceSeparation: "reference_separation",
	originalSongResolution: "original_song_resolution",
	originalSongAudio: "original_song_audio",
	referenceBgmAlignment: "reference_bgm_alignment",
	imageGeneration: "image_generation",
	videoGeneration: "video_generation",
	musicRecognition: "music_recognition",
	videoRestyle: "video_restyle",
	backgroundRemoval: "background_removal",
	videoAiEdit: "video_ai_edit",
	translation: "translation",
	audioSearch: "audio_search",
	audioEmbedding: "audio_embedding",
	visualSearch: "visual_search",
	fontRecognition: "font_recognition",
} as const;

export type Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];
