import { CoverrAudioProvider } from "./audio/coverr.ts";
import { FreesoundProvider } from "./audio/freesound.ts";
import { OpenverseProvider } from "./audio/openverse.ts";
import { StableAudioProvider } from "./audio/stable-audio.ts";
// The providers and models a process starts with: the shipped classes and catalog, plus optional modules
// named in FISHCUT_PROVIDER_MODULES (absolute paths separated by ":"). A module exports
// `registerProviders(registry, catalog)` and may add providers and models; nothing here changes for it.
// The daemon (to check params) and each worker process (to run) build the same set this way.

import { ModelCatalog } from "./catalog.ts";
import {
	PROVIDER_SETTINGS_ENV,
	readProviderSettings,
} from "./discovery-settings.ts";
import { WhatFontIsProvider } from "./font/whatfontis.ts";
import { CodexImageProvider } from "./image/codex.ts";
import { GrokImageProvider } from "./image/grok.ts";
import { ShazamioProvider } from "./music/shazamio.ts";
import { ProviderRegistry, type ProviderSet } from "./provider.ts";
import { BgmAlignProvider } from "./reference/bgm-align.ts";
import { YtDlpSongProvider } from "./reference/bgm-audio.ts";
import { MusicBrainzProvider } from "./reference/bgm-resolve.ts";
import { DemucsProvider } from "./reference/demucs.ts";
import { LocalReferenceProvider } from "./reference/local-reference.ts";
import { ReaVideoProvider } from "./reference/rea-video.ts";
import { ClapEmbedder } from "./reference/sfx-embed.ts";
import { YtDlpProvider } from "./reference/yt-dlp.ts";
import { ElevenLabsProvider } from "./remote/elevenlabs.ts";
import { GeminiImageProvider } from "./remote/gemini.ts";
import { InworldProvider } from "./remote/inworld.ts";
import { OpenRouterProvider } from "./remote/openrouter.ts";
import { TypecastProvider } from "./remote/typecast.ts";
import {
	QwenTtsProvider,
	SupertonicProvider,
	WhisperMlxProvider,
} from "./speech/local-speech.ts";
import { AppleVisionProvider } from "./video/apple-vision.ts";
import { ComfyUiProvider } from "./video/comfyui.ts";
import { FalVideoProvider } from "./video/fal.ts";
import { BlenderEeveeProvider } from "./visual/blender-kit.ts";
import { BlenderUnityProvider } from "./visual/blender-unity.ts";
import { CozyClayProvider } from "./visual/cozyclay.ts";
import { HyperFramesProvider } from "./visual/hyperframes.ts";
import { ManimGlProvider } from "./visual/manimgl.ts";
import { SkillRendererProvider } from "./visual/skill-renderer.ts";
import { CoverrProvider } from "./visual-search/coverr.ts";
import { NasaImagesProvider } from "./visual-search/nasa-images.ts";
import { OpenverseImagesProvider } from "./visual-search/openverse-images.ts";
import { PexelsProvider } from "./visual-search/pexels.ts";
import { PixabayProvider } from "./visual-search/pixabay.ts";
import { WikimediaCommonsProvider } from "./visual-search/wikimedia-commons.ts";

export const PROVIDER_MODULES_ENV = "FISHCUT_PROVIDER_MODULES";

export type RegisterProviders = (
	registry: ProviderRegistry,
	catalog: ModelCatalog,
) => void;

export function createDefaultProviders(): ProviderSet {
	return {
		registry: new ProviderRegistry()
			.register(new SupertonicProvider())
			.register(new QwenTtsProvider())
			.register(new WhisperMlxProvider())
			.register(new BlenderEeveeProvider())
			.register(new BlenderUnityProvider())
			.register(new CozyClayProvider())
			.register(new SkillRendererProvider())
			.register(new ShazamioProvider())
			.register(new HyperFramesProvider())
			.register(new ManimGlProvider())
			.register(new LocalReferenceProvider())
			.register(new ReaVideoProvider())
			.register(new YtDlpProvider())
			.register(new DemucsProvider())
			.register(new ClapEmbedder())
			.register(new MusicBrainzProvider())
			.register(new YtDlpSongProvider())
			.register(new BgmAlignProvider())
			.register(new TypecastProvider())
			.register(new ElevenLabsProvider())
			.register(new InworldProvider())
			.register(new StableAudioProvider())
			.register(new OpenRouterProvider())
			.register(new CodexImageProvider())
			.register(new ComfyUiProvider())
			// after Codex and ComfyUI on purpose: the editor picks the first ready provider in registry order, so a new
			// image provider never takes the place of one already there
			.register(new GrokImageProvider())
			// the same reason: after OpenRouter, so a person with both keys keeps OpenRouter as the first ready cloud provider
			.register(new GeminiImageProvider())
			.register(new FalVideoProvider())
			.register(new AppleVisionProvider())
			.register(new OpenverseProvider())
			.register(new FreesoundProvider())
			.register(new CoverrAudioProvider())
			.register(new OpenverseImagesProvider())
			.register(new WikimediaCommonsProvider())
			.register(new NasaImagesProvider())
			.register(new PexelsProvider())
			.register(new PixabayProvider())
			.register(new CoverrProvider())
			.register(new WhatFontIsProvider()),
		catalog: ModelCatalog.shipped(),
	};
}

export function loadProviders(
	env: NodeJS.ProcessEnv = process.env,
): ProviderSet {
	const set = createDefaultProviders();
	const list = (env[PROVIDER_MODULES_ENV] ?? "").split(":").filter(Boolean);
	for (const path of list) {
		// require is synchronous in bun, so the daemon can build its job types without awaiting
		const mod = require(path) as {
			registerProviders?: RegisterProviders;
		};
		if (typeof mod.registerProviders !== "function")
			throw new Error(`${path} does not export registerProviders`);
		mod.registerProviders(set.registry, set.catalog);
	}
	for (const model of readProviderSettings(env[PROVIDER_SETTINGS_ENV])
		.selected) {
		if (
			set.registry.get(model.served_by)?.implements(model.capability) &&
			!set.catalog.get(model.id)
		)
			set.catalog.add(model);
	}
	return set;
}
