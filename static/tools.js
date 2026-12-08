const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const money = (value) => new Intl.NumberFormat("uk-UA", {
    style: "currency", currency: "UAH"
}).format(Number(value));

async function api(path, options = {}) {
    const response = await fetch(path, {
        headers: { "Content-Type": "application/json" }, ...options
    });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Не вдалося завантажити дані.");
    }
    return data;
}

function message(text) {
    const box = $("#message");
    box.textContent = text;
    box.hidden = false;
    box.classList.add("error");
}

$("#cheap-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const price = Number($("#max-price").value);
        const result = await api(`/api/functions/cheap-books?max_price=${encodeURIComponent(price)}`);
        $("#cheap-result").textContent = `${result.count} книг за ціною нижче ${money(result.max_price)}`;
    } catch (error) { message(error.message); }
});

async function loadBelowAverage() {
    try {
        const result = await api("/api/functions/below-average-price");
        $("#below-average-result").textContent = `${result.count} книг дешевше середньої ціни`;
    } catch (error) { message(error.message); }
}

$("#below-average-refresh").addEventListener("click", loadBelowAverage);

$("#department-function-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const id = Number($("#function-department").value);
        const result = await api(`/api/functions/department-books?department_id=${id}`);
        $("#department-result").innerHTML = result.length ? `
            <table><thead><tr><th>Книга</th><th>Видавництво</th><th>Ціна</th></tr></thead><tbody>
            ${result.map(book => `<tr><td>${escapeHtml(book.Title)}</td><td>${escapeHtml(book.PublisherName)}</td><td>${money(book.Price)}</td></tr>`).join("")}
            </tbody></table>` : `<p class="empty">У цьому відділі книг не знайдено.</p>`;
    } catch (error) { message(error.message); }
});

$("#publisher-function-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const name = $("#function-publisher").value;
        const result = await api(`/api/functions/top-receipts-by-publisher?publisher_name=${encodeURIComponent(name)}`);
        const sales = result.filter(row => row.ReceiptId !== null);
        $("#publisher-result").innerHTML = sales.length ? `
            <table><thead><tr><th>Чек</th><th>Продано примірників</th></tr></thead><tbody>
            ${sales.map(row => `<tr><td>№${escapeHtml(row.ReceiptId)}</td><td>${escapeHtml(row.CopiesSold)}</td></tr>`).join("")}
            </tbody></table>` : `<p class="empty">Продажів книг цього видавництва поки немає.</p>`;
    } catch (error) { message(error.message); }
});

$("#discount-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const department = $("#discount-department");
    const percent = Number($("#discount-percent").value);
    const name = department.selectedOptions[0]?.textContent || "обраного відділу";
    if (!confirm(`Знизити ціни всіх книг відділу «${name}» на ${percent}%?`)) return;
    const button = event.target.querySelector("button");
    button.disabled = true;
    try {
        const result = await api("/api/discounts", {
            method: "POST",
            body: JSON.stringify({ department_id: Number(department.value), percent })
        });
        $("#discount-result").textContent = `Ціни оновлено для ${result.updated_books} книг.`;
        $("#cheap-form").requestSubmit();
        loadBelowAverage();
        if ($("#function-department").value) $("#department-function-form").requestSubmit();
    } catch (error) { message(error.message); }
    finally { button.disabled = false; }
});

async function initialize() {
    try {
        const [departments, books] = await Promise.all([api("/api/departments"), api("/api/books")]);
        $("#function-department").innerHTML = departments.map(d =>
            `<option value="${d.DepartmentId}">${escapeHtml(d.Name)}</option>`).join("");
        $("#discount-department").innerHTML = departments.map(d =>
            `<option value="${d.DepartmentId}">${escapeHtml(d.Name)}</option>`).join("");
        const publishers = [...new Set(books.map(book => book.PublisherName))].sort((a, b) => a.localeCompare(b, "uk"));
        $("#function-publisher").innerHTML = publishers.map(name =>
            `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("");
        $("#cheap-form").requestSubmit();
        loadBelowAverage();
        if (departments.length) $("#department-function-form").requestSubmit();
        if (publishers.length) $("#publisher-function-form").requestSubmit();
    } catch (error) { message(error.message); }
}
initialize();