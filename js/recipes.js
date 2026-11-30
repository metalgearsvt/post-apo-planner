// Blueprint recipes: what to pick up in a selected area and the pattern to build from it (see js/blueprint.js).
//
// A recipe:
//   id, name, about     - shown in the Layout tab
//   source              - { terrain, label }: the tiles picked up in the area (they are moved into the layout)
//   options             - settings shown as drop-downs: { key, label, default, choices(catalog) -> [[id, name]] }
//   pattern(opts)       - the cells of one copy, relative to its anchor: { dx, dy, terrain?, bld?, role? }
//   per                 - one line describing one copy

export const RECIPES = [
  {
    id: 'copper_saf',
    name: 'Copper + Space Age Factories',
    about: 'Each copper tile gets a building on it and its own four Space Age Factories, one on every side. '
      + 'A factory boosts only once, so no two copper tiles share one.',
    source: { terrain: 'copperfield', label: 'Copper Field' },
    options: [
      {
        key: 'centre', label: 'On the copper', default: 'heavy_foundry',
        // Foundries and chip factories that can stand on a Copper Field.
        choices: (catalog) => ['heavy_foundry', 'foundry', 'eco_foundry', 'heavychipfactory', 'chipfactory', 'chip_factory_red', 'spaceagefactory']
          .map((id) => catalog.bMap.get(id)).filter((b) => b && (!b.tiles || b.tiles.includes('copperfield'))).map((b) => [b.id, b.name]),
      },
    ],
    pattern: (o) => [
      { dx: 0, dy: 0, terrain: 'copperfield', bld: o.centre, role: 'centre' },
      { dx: 0, dy: -1, bld: 'spaceagefactory', role: 'arm' },
      { dx: 1, dy: 0, bld: 'spaceagefactory', role: 'arm' },
      { dx: 0, dy: 1, bld: 'spaceagefactory', role: 'arm' },
      { dx: -1, dy: 0, bld: 'spaceagefactory', role: 'arm' },
    ],
  },
];
