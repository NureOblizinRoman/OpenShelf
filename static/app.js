const $ = (selector) => document.querySelector(selector);
let departments = [];
let employees = [];
let books = [];
let activeDepartment = null;
let activeBook = null;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const money = (value) => new Intl.NumberFormat("uk-UA", { style: "currency", currency: "UAH" }).format(Number(value));
const bookTone = (id) => `tone-${id % 4}`;
const initials = (title) => String(title).split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();

async function api(path, options = {}) {
    const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Помилка запиту.");
    return data;
}

function message(text, isError = false) {
    const box = $("#message");
    box.textContent = text;
    box.classList.toggle("error", isError);
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function dialogMessage(text, isError = false) {
    const box = $("#dialog-message");
    box.textContent = text;
    box.classList.toggle("error", isError);
    box.hidden = false;
}

function renderDepartments() {
    $("#departments").innerHTML = [
        `<button type="button" data-department="all" class="${activeDepartment === null ? "active" : ""}">Усі книги</button>`,
        ...departments.map(d => `<button type="button" data-department="${d.DepartmentId}" class="${activeDepartment === d.DepartmentId ? "active" : ""}">${escapeHtml(d.Name)}</button>`)
    ].join("");
    $("#departments").querySelectorAll("button").forEach(button => button.addEventListener("click", () => {
        activeDepartment = button.dataset.department === "all" ? null : Number(button.dataset.department);
        renderDepartments();
        renderBooks();
    }));
}

function renderBooks() {
    const query = $("#catalog-search").value.trim().toLocaleLowerCase("uk");
    const sort = $("#catalog-sort").value;
    const shown = books.filter(book =>
        (activeDepartment === null || book.DepartmentId === activeDepartment) &&
        [book.Title, book.Author, book.PublisherName].some(value =>
            String(value ?? "").toLocaleLowerCase("uk").includes(query))
    );
    if (sort === "title") shown.sort((a, b) => a.Title.localeCompare(b.Title, "uk"));
    if (sort === "price-asc") shown.sort((a, b) => Number(a.Price) - Number(b.Price));
    if (sort === "price-desc") shown.sort((a, b) => Number(b.Price) - Number(a.Price));
    const lastTwo = shown.length % 100;
    const lastDigit = shown.length % 10;
    const noun = lastDigit === 1 && lastTwo !== 11 ? "книга" :
        lastDigit >= 2 && lastDigit <= 4 && (lastTwo < 12 || lastTwo > 14) ? "книги" : "книг";
    $("#catalog-count").textContent = `${shown.length} ${noun} у каталозі`;
    $("#book-grid").innerHTML = shown.length ? shown.map(book => `
        <article class="book-card">
            <div class="card-cover ${bookTone(book.BookId)}"><span>${escapeHtml(initials(book.Title))}</span></div>
            <div class="card-body">
                <p class="card-department">${escapeHtml(book.DepartmentName)}</p>
                <h3>${escapeHtml(book.Title)}</h3>
                <p class="card-author">${escapeHtml(book.Author || "Автор не вказаний")}</p>
                <div class="card-bottom"><span class="price">${money(book.Price)}</span>
                <button type="button" data-book="${book.BookId}">Детальніше</button></div>
            </div>
        </article>`).join("") : `<p class="empty">За заданими умовами книг не знайдено.</p>`;
    $("#book-grid").querySelectorAll("[data-book]").forEach(button =>
        button.addEventListener("click", () => showBook(Number(button.dataset.book))));
}

$("#catalog-search").addEventListener("input", renderBooks);
$("#catalog-sort").addEventListener("change", renderBooks);

async function showBook(bookId) {
    try {
        const book = await api(`/api/books/${bookId}`);
        activeBook = book;
        const dialog = $("#book-dialog");
        $("#dialog-message").hidden = true;
        $("#detail-title").textContent = book.Title;
        $("#detail-cover").className = `detail-cover ${bookTone(book.BookId)}`;
        $("#detail-cover").textContent = initials(book.Title);
        $("#detail-department").textContent = book.DepartmentName;
        $("#detail-author").textContent = book.Author || "Автор не вказаний";
        $("#detail-facts").innerHTML = `
            <dt>Видавництво</dt><dd>${escapeHtml(book.PublisherName)}</dd>
            <dt>Рік видання</dt><dd>${escapeHtml(book.PublicationYear || "–")}</dd>
            <dt>Ціна</dt><dd>${money(book.Price)}</dd>
            <dt>На складі</dt><dd>${escapeHtml(book.InStock)} прим.</dd>`;
        $("#detail-description").textContent = book.Description || "Опис не вказаний.";
        const deptEmployees = employees.filter(e => e.DepartmentId === book.DepartmentId);
        $("#employee").innerHTML = deptEmployees.map(e =>
            `<option value="${e.EmployeeId}">${escapeHtml(e.FullName)}</option>`).join("");
        $("#sales-list").innerHTML = book.Sales.length ? book.Sales.map(sale => `
            <div class="sale-row">
                <strong>Чек №${escapeHtml(sale.ReceiptId)}</strong><strong>${money(sale.LineTotal)}</strong>
                <small>${escapeHtml(sale.SoldAt)} · ${escapeHtml(sale.EmployeeName)}</small>
                <small>${escapeHtml(sale.Quantity)} прим. × ${money(sale.UnitPrice)}</small>
            </div>`).join("") : `<p class="empty">Продажів цієї книги ще немає.</p>`;
        if (!dialog.open) dialog.showModal();
    } catch (error) {
        if ($("#book-dialog").open) dialogMessage(error.message, true);
        else message(error.message, true);
    }
}

$("#dialog-close").addEventListener("click", () => $("#book-dialog").close());
$("#book-dialog").addEventListener("click", (event) => {
    if (event.target === $("#book-dialog")) $("#book-dialog").close();
});

async function refreshCatalog() {
    books = await api("/api/books");
    renderBooks();
}

$("#sale-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeBook) return;
    const button = event.target.querySelector("button");
    button.disabled = true;
    try {
        const sale = await api("/api/sales", { method: "POST", body: JSON.stringify({
            book_id: activeBook.BookId,
            employee_id: Number($("#employee").value),
            quantity: Number($("#quantity").value)
        }) });
        await refreshCatalog();
        await showBook(activeBook.BookId);
        dialogMessage(`Продаж оформлено. Створено чек №${sale.ReceiptId}.`);
    } catch (error) { dialogMessage(error.message, true); }
    finally { button.disabled = false; }
});

async function initialize() {
    try {
        [departments, employees, books] = await Promise.all([
            api("/api/departments"), api("/api/employees"), api("/api/books")
        ]);
        renderDepartments();
        renderBooks();
    } catch (error) { message(`Не вдалося завантажити каталог: ${error.message}`, true); }
}
initialize();