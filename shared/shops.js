// Drive-in garages (GTA 2 style): park inside the glowing pad to buy car weapons, a respray or repairs.
// Placed at the real garages / fuel stations in Västerås (addresses from Overture places data).

// Car weapons: index stored on the car as `cw`, ammo as `ca`
export const CAR_WEAPONS = [
  null,
  { key: 'cmg', name: 'CAR MACHINE GUNS', rate: 0.08, dmg: 20, range: 45, ammo: 300, color: '#ff9a2a' },
  { key: 'crocket', name: 'CAR ROCKETS', rate: 0.9, ammo: 12, color: '#ff3b6b' },
  { key: 'oil', name: 'OIL SLICK', rate: 0.25, ammo: 30, color: '#9a7cff' },
  { key: 'mines', name: 'MINES', rate: 0.9, ammo: 8, color: '#8aff5a' },
  { key: 'cannon', name: 'TANK CANNON', rate: 1.25, ammo: 999, color: '#ffe080' }, // only on the tank, never sold
];

// ll: real address [lon, lat] (Overture places data); the pad snaps to the nearest street
export const SHOPS = [
  { name: 'Ramström Bilverkstad', sells: 'cmg', price: 600, ll: [16.60363, 59.61613] },      // Brandthovdagatan 2
  { name: 'RW Automotive', sells: 'crocket', price: 1200, ll: [16.56091, 59.61670] },        // Pressverksgatan 4
  { name: 'MekoPartner Bilverkstad', sells: 'mines', price: 800, ll: [16.56393, 59.61730] }, // Malmabergsgatan 23
  { name: 'Preem', sells: 'oil', price: 300, ll: [16.54516, 59.60331] },                     // Lögarängsvägen 1
  { name: 'Preem Stockholmsvägen', sells: 'oil', price: 300, ll: [16.60157, 59.61362] },     // Stockholmsvägen 128
  { name: 'Däckia', sells: 'respray', price: 200, ll: [16.55607, 59.61253] },                // Östermalmsgatan 1
  { name: 'Mecena Bilservice', sells: 'repair', price: 150, ll: [16.56914, 59.61401] },      // Pilgatan 8
  { name: 'Markörens Bilverkstad', sells: 'repair', price: 150, ll: [16.54776, 59.62485] },  // Emausgatan 35
];
export const SHOP_COLORS = { cmg: '#ff9a2a', crocket: '#ff3b6b', mines: '#8aff5a', oil: '#9a7cff', respray: '#41e2ff', repair: '#ffe14a' };
export const SHOP_LABEL = { cmg: 'CAR MACHINE GUNS', crocket: 'CAR ROCKETS', mines: 'MINES', oil: 'OIL SLICK', respray: 'RESPRAY · LOSE THE COPS', repair: 'REPAIR' };

export function placeShops(map) {
  const g = map.carGraph;
  return SHOPS.map((s, id) => {
    const [ax, ay] = map.proj(s.ll[0], s.ll[1]);
    const u = g.nearest(ax, ay, 200);
    const x = u >= 0 ? g.x(u) : ax, y = u >= 0 ? g.y(u) : ay;
    return { ...s, id, x, y, r: 5.5 };
  });
}
