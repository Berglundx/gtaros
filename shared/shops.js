// Drive-in garages (GTA 2 style): park inside the glowing pad to buy car weapons, a respray or repairs.
// Placed at real garages / fuel stations in Västerås centrum (from Overture places data).

// Car weapons: index stored on the car as `cw`, ammo as `ca`
export const CAR_WEAPONS = [
  null,
  { key: 'cmg', name: 'CAR MACHINE GUNS', rate: 0.08, dmg: 20, range: 45, ammo: 300, color: '#ff9a2a' },
  { key: 'crocket', name: 'CAR ROCKETS', rate: 0.9, ammo: 12, color: '#ff3b6b' },
  { key: 'oil', name: 'OIL SLICK', rate: 0.25, ammo: 30, color: '#9a7cff' },
  { key: 'mines', name: 'MINES', rate: 0.9, ammo: 8, color: '#8aff5a' },
];

// at: approximate location (map metres); the pad snaps to the nearest street
export const SHOPS = [
  { name: 'Ramström Bilverkstad', sells: 'cmg', price: 600, at: [1265, 945] },
  { name: 'RW Automotive', sells: 'crocket', price: 1200, at: [1966, 421] },
  { name: 'MekoPartner Bilverkstad', sells: 'mines', price: 800, at: [2136, 354] },
  { name: 'Preem', sells: 'oil', price: 300, at: [1079, 1900] },
  { name: 'Däckia', sells: 'respray', price: 200, at: [1694, 881] },
  { name: 'Mecena Bilservice', sells: 'repair', price: 150, at: [2429, 717] },
];
export const SHOP_COLORS = { cmg: '#ff9a2a', crocket: '#ff3b6b', mines: '#8aff5a', oil: '#9a7cff', respray: '#41e2ff', repair: '#ffe14a' };
export const SHOP_LABEL = { cmg: 'CAR MACHINE GUNS', crocket: 'CAR ROCKETS', mines: 'MINES', oil: 'OIL SLICK', respray: 'RESPRAY · LOSE THE COPS', repair: 'REPAIR' };

export function placeShops(map) {
  const g = map.carGraph;
  return SHOPS.map((s, id) => {
    const u = g.nearest(s.at[0], s.at[1], 200);
    const x = u >= 0 ? g.x(u) : s.at[0], y = u >= 0 ? g.y(u) : s.at[1];
    return { ...s, id, x, y, r: 5.5 };
  });
}
