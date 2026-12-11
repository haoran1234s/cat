/**
 * 14 种猫咪花色/品种配置定义。
 */

export const CAT_IDS = [
  "kuro",
  "mugi",
  "hana",
  "shiro",
  "saba",
  "hachi",
  "sabi",
  "gray",
  "kiji",
  "siam",
  "ragdoll",
  "siberian",
  "norwegian",
  "sphynx",
] as const;

export type CatId = (typeof CAT_IDS)[number];

export interface CatBreed {
  /** 品种唯一标识，对应 data-cat 与 URL 查询参数 ?cat= */
  id: CatId;
  /** 日文原站名称，用于 aria-label 与无障碍播报 */
  label: string;
}

export const CAT_BREEDS: readonly CatBreed[] = [
  { id: "kuro", label: "黒猫" },
  { id: "mugi", label: "茶トラ" },
  { id: "hana", label: "三毛猫" },
  { id: "shiro", label: "白猫" },
  { id: "saba", label: "サバトラ" },
  { id: "hachi", label: "ハチワレ" },
  { id: "sabi", label: "サビ猫" },
  { id: "gray", label: "グレー単色" },
  { id: "kiji", label: "キジトラ" },
  { id: "siam", label: "シャム猫" },
  { id: "ragdoll", label: "ラグドール" },
  { id: "siberian", label: "サイベリアン" },
  { id: "norwegian", label: "ノルウェージャン・フォレスト・キャット" },
  { id: "sphynx", label: "スフィンクス" },
];

export const CAT_LABEL_MAP: Record<CatId, string> = Object.fromEntries(
  CAT_BREEDS.map((cat) => [cat.id, cat.label])
) as Record<CatId, string>;

export function isCatId(value: string | null): value is CatId {
  return value !== null && Object.prototype.hasOwnProperty.call(CAT_LABEL_MAP, value);
}
