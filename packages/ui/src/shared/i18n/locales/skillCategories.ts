import { skillCategoryFormsZhCN, skillCategoryFormsEnUS } from "./skillCategoryForms.js";
export const skillCategoriesZhCN = {
  ...skillCategoryFormsZhCN,
  "settings.skillCategories.sharedRoot":
    "当前项目目录与个人数据目录重合，无法区分保存范围。请在其他项目中创建技能。",
  "settings.skillCategories.manageShort": "管理分类",
  "settings.skillCategories.modeConflict":
    "该名称已有其他使用模式配置。请换一个名称或先检查现有设置。",
  "settings.skills.create.open": "新建技能",
  "settings.skills.create.taskCreateFailed":
    "无法为当前所选来源创建新会话，请稍后重试或检查该 Agent 是否可用。",
  "settings.skillCategories.byCategory": "按分类",
  "settings.skillCategories.bySource": "按来源",
  "settings.skillCategories.groupBy": "分组方式",
  "settings.skillCategories.all": "全部",
  "settings.skillCategories.showMore": "更多分类",
  "settings.skillCategories.less": "收起",
  "settings.skillCategories.move": "更改 {name} 的分类，当前为{category}",
  "settings.skillCategories.empty": "此分类还没有技能，可以在这里新建技能，或从全部技能中移入。",
  "settings.skillCategories.stale": "分类已在别处更改。已刷新，请核对后重试。",
  "settings.skillCategories.exists": "该目录中已有同名技能，请换个名称。",
  "settings.skillCategories.busy": "正在保存，请稍后再试。",
  "settings.skillCategories.created": "已创建技能 {name}",
  "settings.skillCategories.moved": "{name} 已移至{category}",
  "settings.skillCategories.readOnly": "当前主机不支持编辑分类，或分类配置无法读取。",
};

export const skillCategoriesEnUS = {
  ...skillCategoryFormsEnUS,
  "settings.skillCategories.sharedRoot":
    "The workspace and personal data folder overlap. Open another project to keep the two skill scopes separate.",
  "settings.skillCategories.manageShort": "Manage",
  "settings.skillCategories.modeConflict":
    "An existing setting overrides this skill’s mode. Choose another name or check your settings first.",
  "settings.skills.create.open": "New skill",
  "settings.skills.create.taskCreateFailed":
    "Could not create a new task for the selected agent. Check availability and try again.",
  "settings.skillCategories.byCategory": "Category",
  "settings.skillCategories.bySource": "Source",
  "settings.skillCategories.groupBy": "Group by",
  "settings.skillCategories.all": "All",
  "settings.skillCategories.showMore": "Show more",
  "settings.skillCategories.less": "Show less",
  "settings.skillCategories.move": "Change category for {name}, currently {category}",
  "settings.skillCategories.empty":
    "This category is empty. Create a skill here or move one from All.",
  "settings.skillCategories.stale":
    "Categories changed elsewhere. Check the refreshed list and try again.",
  "settings.skillCategories.exists": "A skill with this name already exists in this directory.",
  "settings.skillCategories.busy": "Saving changes. Please try again shortly.",
  "settings.skillCategories.created": "Created skill {name}",
  "settings.skillCategories.moved": "Moved {name} to {category}",
  "settings.skillCategories.readOnly":
    "This host cannot edit categories or load the category settings.",
};
