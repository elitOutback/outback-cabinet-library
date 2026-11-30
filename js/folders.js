/**
 * Folder dropdowns for Browse. The library tabs carry folderPath (their folders in the CABINET
 * LIBRARY tab bar, outermost first). The first dropdown lists the top folders (and any tab not in
 * a folder); picking a folder adds a dropdown under it with what is inside, as deep as it goes.
 * Cabinets show only for the tab picked at the bottom. A folder with one thing in it opens it
 * by itself.
 */

/** Folder tree: { name, path, folders: [node], tabs: [category] } in library tab order. */
export function folderTree(categories) {
  const root = { name: "", path: [], folders: [], tabs: [] };
  for (const category of categories || []) {
    let node = root;
    for (const name of category.folderPath || []) {
      let next = node.folders.find((item) => item.name === name);
      if (!next) {
        next = { name, path: [...node.path, name], folders: [], tabs: [] };
        node.folders.push(next);
      }
      node = next;
    }
    node.tabs.push(category);
  }
  return root;
}

/** What one dropdown offers: folders first ("f:name"), then tabs ("t:elementId"). */
export function levelChoices(node) {
  return [
    ...node.folders.map((folder) => ({ value: `f:${folder.name}`, label: `📁 ${folder.name}`, folder })),
    ...node.tabs.map((tab) => ({ value: `t:${tab.elementId}`, label: `${tab.name} (${tab.cabinetCount ?? tab.cabinets?.length ?? 0})`, tab })),
  ];
}

/**
 * Walk the saved picks (["f:Trailer", "f:Gooseneck", "t:<id>"]) down the tree. Picks that no
 * longer exist are dropped; a level with exactly one choice is picked by itself.
 * Returns { levels: [{ node, choices, value }], picks, tab, folder }.
 */
export function resolveBrowse(tree, picks) {
  const levels = [];
  const kept = [];
  let node = tree;
  let tab = null;
  for (let depth = 0; node && !tab; depth += 1) {
    const choices = levelChoices(node);
    if (!choices.length) break;
    let value = picks?.[depth];
    if (!choices.some((choice) => choice.value === value)) value = choices.length === 1 ? choices[0].value : "";
    levels.push({ node, choices, value });
    if (!value) break;
    kept.push(value);
    const choice = choices.find((item) => item.value === value);
    if (choice.tab) tab = choice.tab;
    else node = choice.folder;
  }
  const last = levels[levels.length - 1];
  return { levels, picks: kept, tab, folder: tab ? null : last && !last.value ? last.node : null };
}

/** Every tab under a folder node, nested ones too (for searching inside a folder). */
export function tabsUnder(node) {
  if (!node) return [];
  return [...node.tabs, ...node.folders.flatMap(tabsUnder)];
}
