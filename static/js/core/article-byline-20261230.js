// 诗词显示“朝代 作者”，句子显示“作者《出处》”
export function articleByline(article) {
    if (article.type === "quote") return `${article.author || ""}${article.source ? `《${article.source}》` : ""}`;
    return [article.dynasty, article.author].filter(Boolean).join(" ");
}
