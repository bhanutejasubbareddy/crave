import { apiUrl } from "../utils/routes.js";
import { $ } from "../utils/dom.js";
import { showDialog } from "./modal.js";

export function openFoodAnalysisDialog() {
  showDialog(`<div class="simple-dialog"><p class="section-kicker">A LITTLE FOOD FOR THOUGHT</p><h2 id="dialog-title">Ask Gemini about a food</h2><p>Enter a dish or food description to get an AI-generated analysis.</p><form id="food-analysis-form" class="checkout-form"><label>Food item or description<textarea name="food" placeholder="For example: paneer tikka with mint chutney" required minlength="2" maxlength="500"></textarea></label><button class="primary-button checkout-submit" type="submit">Analyze with Gemini</button></form><p class="analysis-note">AI-generated nutrition information is an estimate. Check ingredients and allergens with the restaurant.</p><section class="food-analysis-result hidden" id="food-analysis-result" aria-live="polite"><h3>Gemini's analysis</h3><p id="food-analysis-text"></p></section><p class="food-analysis-status" id="food-analysis-status" role="status" aria-live="polite"></p></div>`);
  $("#dialog-content textarea[name='food']").focus();
}

export async function analyzeFoodItem(form) {
  const submitButton = form.querySelector("button[type='submit']");
  const result = $("#food-analysis-result");
  const resultText = $("#food-analysis-text");
  const status = $("#food-analysis-status");
  submitButton.disabled = true;
  submitButton.textContent = "Analyzing...";
  result.classList.add("hidden");
  resultText.textContent = "";
  status.textContent = "Asking Gemini...";

  try {
    const endpoint = apiUrl("/api/analyze-food");
    if (!endpoint) {
      throw new Error("Food analysis needs a separately hosted Node backend. GitHub Pages only hosts the frontend.");
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ food: new FormData(form).get("food").trim() }),
    });
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (!response.ok) {
        throw new Error(response.status === 404
          ? "Gemini isn't connected yet. Add the secure POST /api/analyze-food backend to enable analysis."
          : `The analysis service returned an invalid response (${response.status}).`);
      }
      throw new Error("The analysis service returned an invalid response.");
    }

    if (!response.ok) {
      throw new Error(typeof data?.error === "string" ? data.error : `Gemini analysis failed (${response.status}).`);
    }
    if (typeof data?.analysis !== "string" || !data.analysis.trim()) {
      throw new Error("The analysis service didn't return an analysis. Please try again.");
    }

    resultText.textContent = data.analysis.trim();
    result.classList.remove("hidden");
    status.textContent = "";
  } catch (error) {
    console.error("Food analysis request failed.", error);
    status.textContent = error instanceof Error
      ? error.message
      : "Could not analyze this food item. Please try again.";
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Analyze with Gemini";
  }
}

