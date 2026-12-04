import { $ } from "../utils/dom.js";
import { debounce } from "../utils/debounce.js";
import { showToast } from "./toast.js";

export function syncSearchClearButton() {
  $("#search-clear-button").hidden = !$("#search-input").value.trim();
}

export function attachVoiceSearch(setQuery) {
  const voiceButton = $("#voice-search-button");
  if (!voiceButton || voiceButton.dataset.bound === "true") return;

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;

  const setListeningState = (listening) => {
    voiceButton.classList.toggle("active", listening);
    voiceButton.setAttribute("aria-pressed", String(listening));
    voiceButton.title = listening ? "Listening for voice input" : "Search by voice";
  };

  if (!SpeechRecognition) {
    voiceButton.title = "Voice search is not supported in this browser";
    voiceButton.disabled = true;
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = "en-IN";
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => setListeningState(true);
  recognition.onend = () => setListeningState(false);

  recognition.onerror = (event) => {
    const message = event.error === "not-allowed"
      ? "Microphone access was blocked. Please allow it and try again."
      : event.error === "no-speech"
        ? "No speech was detected. Try speaking a little louder."
        : "Voice search could not process your request. Please try again.";
    showToast(message);
  };

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim();
    if (!transcript) return;
    $("#search-input").value = transcript;
    $("#hero-search-input").value = transcript;
    setQuery(transcript);
    syncSearchClearButton();
    showToast(`Searched for “${transcript}”`);
  };

  voiceButton.addEventListener("click", () => {
    if (voiceButton.classList.contains("active")) {
      recognition.stop();
      return;
    }

    try {
      recognition.start();
    } catch (error) {
      console.warn("Voice search could not start.", error);
      showToast("Voice search is already active or unavailable.");
    }
  });

  voiceButton.dataset.bound = "true";
}


export function bindSearchBar({ onSearchInput, onHeroInput, onSearch }) {
  const searchInput = $("#search-input");
  const heroSearchInput = $("#hero-search-input");
  const clearButton = $("#search-clear-button");
  const debouncedSearchInput = debounce(onSearchInput);
  const debouncedHeroInput = debounce(onHeroInput);
  const submitSearch = (value) => {
    debouncedSearchInput.cancel();
    debouncedHeroInput.cancel();
    onSearch(value);
    syncSearchClearButton();
  };
  searchInput.addEventListener("input", (event) => {
    syncSearchClearButton();
    debouncedSearchInput(event.target.value);
  });
  heroSearchInput.addEventListener("input", (event) => {
    syncSearchClearButton();
    debouncedHeroInput(event.target.value);
  });
  $("#hero-search-button").addEventListener("click", () => submitSearch(heroSearchInput.value));
  heroSearchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submitSearch(event.target.value);
  });
  clearButton.addEventListener("click", () => {
    searchInput.value = "";
    heroSearchInput.value = "";
    submitSearch("");
    searchInput.focus();
  });
  syncSearchClearButton();
}
