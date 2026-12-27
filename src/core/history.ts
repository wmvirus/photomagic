import { createDefaultRecipe, type EditRecipe } from '../types/photo';

export interface RecipeHistoryState {
  past: EditRecipe[];
  present: EditRecipe;
  future: EditRecipe[];
}

const MAX_HISTORY_ENTRIES = 60;

export function cloneRecipe(recipe: EditRecipe): EditRecipe {
  return {
    ...recipe,
    crop: { ...recipe.crop },
    adjustments: { ...recipe.adjustments },
    frame: { ...recipe.frame },
  };
}

export function recipesEqual(a: EditRecipe, b: EditRecipe): boolean {
  return (
    a.version === b.version &&
    a.rotate90 === b.rotate90 &&
    Math.abs(a.straightenDeg - b.straightenDeg) < 1e-4 &&
    a.straightenSource === b.straightenSource &&
    Math.abs(a.autoExposureEv - b.autoExposureEv) < 1e-4 &&
    Math.abs(a.crop.left - b.crop.left) < 1e-5 &&
    Math.abs(a.crop.top - b.crop.top) < 1e-5 &&
    Math.abs(a.crop.width - b.crop.width) < 1e-5 &&
    Math.abs(a.crop.height - b.crop.height) < 1e-5 &&
    a.filterId === b.filterId &&
    a.filterVersion === b.filterVersion &&
    a.filterIntensity === b.filterIntensity &&
    a.adjustments.brightness === b.adjustments.brightness &&
    a.adjustments.temperature === b.adjustments.temperature &&
    a.adjustments.vibrance === b.adjustments.vibrance &&
    a.frame.type === b.frame.type &&
    a.frame.widthPct === b.frame.widthPct
  );
}

export function isRecipeModified(recipe: EditRecipe): boolean {
  const def = createDefaultRecipe();
  // Frame widthPct remembered while frame.type === 'none' does not count as visual edit
  const normalizedA =
    recipe.frame.type === 'none'
      ? { ...recipe, frame: { ...recipe.frame, widthPct: def.frame.widthPct } }
      : recipe;
  return !recipesEqual(normalizedA, def);
}

export function createRecipeHistory(
  initial: EditRecipe = createDefaultRecipe(),
): RecipeHistoryState {
  return {
    past: [],
    present: cloneRecipe(initial),
    future: [],
  };
}

export function commitRecipeChange(
  state: RecipeHistoryState,
  nextRecipe: EditRecipe,
): RecipeHistoryState {
  if (recipesEqual(state.present, nextRecipe)) {
    return state;
  }
  const nextPast = [...state.past, cloneRecipe(state.present)];
  if (nextPast.length > MAX_HISTORY_ENTRIES) {
    nextPast.shift();
  }
  return {
    past: nextPast,
    present: cloneRecipe(nextRecipe),
    future: [],
  };
}

export function replaceRecipeTransient(
  state: RecipeHistoryState,
  nextRecipe: EditRecipe,
): RecipeHistoryState {
  return {
    ...state,
    present: cloneRecipe(nextRecipe),
  };
}

export function commitTransientDrag(
  state: RecipeHistoryState,
  snapshotBeforeDrag: EditRecipe,
  finalRecipe: EditRecipe,
): RecipeHistoryState {
  if (recipesEqual(snapshotBeforeDrag, finalRecipe)) {
    return {
      ...state,
      present: cloneRecipe(snapshotBeforeDrag),
    };
  }
  const nextPast = [...state.past, cloneRecipe(snapshotBeforeDrag)];
  if (nextPast.length > MAX_HISTORY_ENTRIES) {
    nextPast.shift();
  }
  return {
    past: nextPast,
    present: cloneRecipe(finalRecipe),
    future: [],
  };
}

export function undoRecipeHistory(
  state: RecipeHistoryState,
): RecipeHistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  const nextPast = state.past.slice(0, -1);
  return {
    past: nextPast,
    present: cloneRecipe(previous),
    future: [cloneRecipe(state.present), ...state.future],
  };
}

export function redoRecipeHistory(
  state: RecipeHistoryState,
): RecipeHistoryState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  const nextFuture = state.future.slice(1);
  return {
    past: [...state.past, cloneRecipe(state.present)],
    present: cloneRecipe(next),
    future: nextFuture,
  };
}

export function resetRecipeInHistory(
  state: RecipeHistoryState,
): RecipeHistoryState {
  return commitRecipeChange(state, createDefaultRecipe());
}
