const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });
const money = (value) => new Intl.NumberFormat("uk-UA", {
    style: "currency", currency: "UAH"
}).format(Number(value));

const labels = {
    DepartmentId: "№ відділу", PublisherId: "№ видавництва", EmployeeId: "№ працівника",
    BookId: "№ книги", ReceiptId: "№ чека", Name: "Назва", Information: "Інформація",
    Country: "Країна", FullName: "Працівник", Position: "Посада", Title: "Назва книги",
    AuthorName: "Автор", PublicationYear: "Рік видання", Price: "Ціна", InStock: "На складі",
    Description: "Опис", SoldAt: "Дата продажу", Quantity: "Кількість",
    UnitPrice: "Ціна продажу", ItemCount: "Позицій", Total: "Сума", LineTotal: "Разом",
    LogId: "№ запису", OldQuantity: "Було",
    NewQuantity: "Стало", ModifiedAt: "Час зміни", AttemptId: "№ спроби",
    AttemptedAt: "Час спроби", Reason: "Причина"
};

const sections = {
    departments: {
        title: "Відділи",
        key: ["DepartmentId"], fields: ["DepartmentId", "Name", "Information"],
        required: ["Name"]
    },
    publishers: {
        title: "Видавництва",
        key: ["PublisherId"], fields: ["PublisherId", "Name", "Country"],
        required: ["Name"]
    },
    employees: {
        title: "Працівники",
        key: ["EmployeeId"], fields: ["EmployeeId", "FullName", "Position", "DepartmentId"],
        required: ["FullName", "Position", "DepartmentId"]
    },
    books: {
        title: "Книги",
        key: ["BookId"], fields: ["BookId", "Title", "AuthorName", "PublisherId", "DepartmentId", "PublicationYear", "Price", "InStock", "Description"],
        required: ["Title", "AuthorName", "PublisherId", "DepartmentId", "Price"]
    },
    receipts: {
        title: "Чеки",
        key: ["ReceiptId"], fields: ["ReceiptId", "SoldAt", "EmployeeId", "ItemCount", "Total"],
        required: ["EmployeeId"]
    },
    "receipt-item-logs": {
        title: "Зміни позицій",
        path: "/api/insights/receipt-item-logs", fields: ["LogId", "ReceiptId", "BookId", "OldQuantity", "NewQuantity", "ModifiedAt"]
    },
    "book-insert-attempts": {
        title: "Спроби додавання книг",
        path: "/api/insights/book-insert-attempts", fields: ["AttemptId", "Title", "AttemptedAt", "Reason"]
    }
};

const references = {
    DepartmentId: ["departments", "DepartmentId", "Name"],
    PublisherId: ["publishers", "PublisherId", "Name"],
    EmployeeId: ["employees", "EmployeeId", "FullName"],
    BookId: ["books", "BookId", "Title"],
    ReceiptId: ["receipts", "ReceiptId", "ReceiptId"]
};

let active = "books";
let data = [];
let cache = {};
let sortField = "BookId";
let sortDirection = 1;
let editing = null;
let editingSection = null;
let openedReceipt = null;
let receiptItems = [];

async function api(path, options = {}) {
    const response = await fetch(path, {
        headers: { "Content-Type": "application/json" }, ...options
    });
    const result = await response.json();
    if (!response.ok) {
        throw new Error(typeof result.detail === "string" ? result.detail : "Не вдалося виконати дію.");
    }
    return result;
}

function showMessage(text, isError = false) {
    const box = $("#manage-message");
    box.textContent = text;
    box.classList.toggle("error", isError);
    box.hidden = false;
}

function showEditError(text) {
    $("#edit-message").textContent = text;
    $("#edit-message").hidden = false;
}

function renderTabs() {
    $("#manage-tabs").innerHTML = Object.entries(sections).filter(([, section]) => !section.hidden).map(([id, section]) => `
        <button type="button" role="tab" data-section="${id}" class="${section.key ? "" : "journal-tab"}" aria-selected="${id === active}">${escapeHtml(section.title)}</button>
    `).join("");
}

function displayValue(field, value) {
    if (value === null || value === undefined || value === "") return "–";
    if (field === "IsDisabled") return value ? "Так" : "Ні";
    if (["Price", "UnitPrice", "Total", "LineTotal"].includes(field)) return money(value);
    const reference = references[field];
    if (reference) {
        const [section, idField, titleField] = reference;
        if (idField === titleField) return String(value);
        if (section !== active) {
            const related = (cache[section] || []).find(row => row[idField] === value);
            if (related) return `${value} · ${related[titleField]}`;
        }
    }
    return String(value);
}

function visibleRows() {
    const search = $("#table-search").value.trim().toLocaleLowerCase("uk");
    const filterField = $("#filter-column").value;
    const fields = sections[active].fields;
    return data.filter(row => {
        const searchedFields = filterField ? [filterField] : fields;
        return searchedFields.some(field => displayValue(field, row[field]).toLocaleLowerCase("uk").includes(search));
    }).sort((a, b) => {
        const left = a[sortField];
        const right = b[sortField];
        if (left === null || left === undefined) return right === null || right === undefined ? 0 : 1;
        if (right === null || right === undefined) return -1;
        if (typeof left === "number" && typeof right === "number") return (left - right) * sortDirection;
        return collator.compare(String(left), String(right)) * sortDirection;
    });
}

function rowKey(row, sectionId = active) {
    return sections[sectionId].key.map(field => row[field]).join("-");
}

function renderTable() {
    const section = sections[active];
    const shown = visibleRows();
    $("#manage-count").textContent = `Показано ${shown.length} із ${data.length} записів`;
    const header = section.fields.map(field => `
        <th scope="col"><button type="button" data-sort="${field}" aria-label="Сортувати за полем ${escapeHtml(labels[field] || field)}">
            ${escapeHtml(labels[field] || field)}${sortField === field ? (sortDirection === 1 ? " ↑" : " ↓") : ""}
        </button></th>
    `).join("");
    const body = shown.map(row => `
        <tr>${section.fields.map(field => {
            const value = escapeHtml(displayValue(field, row[field]));
            return active === "receipt-item-logs" && field === "ReceiptId"
                ? `<td><button type="button" class="receipt-link" data-open-receipt="${row.ReceiptId}" aria-label="Відкрити чек №${row.ReceiptId}">${value}</button></td>`
                : `<td>${value}</td>`;
        }).join("")}
        ${section.key ? `<td class="row-actions">
            ${active === "receipts" ? `<button type="button" data-items="${rowKey(row)}">Позиції</button>` : ""}
            <button type="button" data-edit="${rowKey(row)}">Змінити</button>
            <button type="button" data-delete="${rowKey(row)}">Видалити</button>
        </td>` : ""}</tr>
    `).join("");
    $("#manage-table").innerHTML = shown.length ? `
        <table><thead><tr>${header}${section.key ? "<th scope=\"col\">Дії</th>" : ""}</tr></thead>
        <tbody>${body}</tbody></table>
    ` : `<p class="empty">Записів не знайдено.</p>`;
}

async function loadSection() {
    const requested = active;
    const section = sections[active];
    $("#manage-message").hidden = true;
    $("#manage-title").textContent = section.title;
    $("#add-row").hidden = !section.key;
    $("#manage-note").textContent = section.note || "";
    $("#manage-note").hidden = !section.note;
    $("#table-search").value = "";
    $("#filter-column").innerHTML = `<option value="">Будь-яке поле</option>` + section.fields.map(field => `
        <option value="${field}">${escapeHtml(labels[field] || field)}</option>
    `).join("");
    sortField = section.fields[0];
    sortDirection = active === "receipts" ? -1 : 1;
    renderTabs();
    $("#manage-count").textContent = "Завантаження...";
    $("#manage-table").textContent = "Завантаження...";
    try {
        const needed = section.fields.filter(field => references[field]).map(field => references[field][0]);
        const missing = [...new Set(needed)].filter(name => name !== active && !cache[name]);
        const [current, ...related] = await Promise.all([
            api(section.path || `/api/manage/${active}`),
            ...missing.map(name => api(`/api/manage/${name}`))
        ]);
        if (active !== requested) return;
        missing.forEach((name, index) => { cache[name] = related[index]; });
        data = current;
        if (section.key) cache[active] = data;
        renderTable();
    } catch (error) {
        if (active !== requested) return;
        data = [];
        renderTable();
        showMessage(error.message, true);
    }
}

function fieldInput(field, value, required) {
    const id = `edit-${field}`;
    const label = escapeHtml(labels[field] || field);
    const requiredAttr = required ? "required" : "";
    if (references[field]) {
        const [section, idField, titleField] = references[field];
        const options = (cache[section] || []).map(row => `
            <option value="${row[idField]}" ${row[idField] === value ? "selected" : ""}>
                ${escapeHtml(titleField === idField ? `№${row[idField]}` : `${row[idField]} · ${row[titleField]}`)}
            </option>
        `).join("");
        return `<label for="${id}">${label}<select id="${id}" name="${field}" ${requiredAttr}>
            <option value="">Оберіть...</option>${options}</select></label>`;
    }
    if (field === "Information" || field === "Description") {
        return `<label for="${id}">${label}<textarea id="${id}" name="${field}" rows="3">${escapeHtml(value ?? "")}</textarea></label>`;
    }
    const numbers = {
        PublicationYear: [1450, 2100, 1], Price: [0.01, "", 0.01], InStock: [0, "", 1],
        Quantity: [1, "", 1], UnitPrice: [0.01, "", 0.01]
    };
    if (numbers[field]) {
        const [min, max, step] = numbers[field];
        return `<label for="${id}">${label}<input id="${id}" name="${field}" type="number"
            min="${min}" ${max ? `max="${max}"` : ""} step="${step}" value="${escapeHtml(value ?? (field === "InStock" ? 0 : ""))}" ${requiredAttr}></label>`;
    }
    if (field === "SoldAt") {
        const dateValue = value ? String(value).replace(" ", "T").slice(0, 19) : "";
        return `<label for="${id}">${label}<input id="${id}" name="${field}" type="datetime-local" step="1" value="${escapeHtml(dateValue)}"></label>`;
    }
    return `<label for="${id}">${label}<input id="${id}" name="${field}" type="text" value="${escapeHtml(value ?? "")}" ${requiredAttr}></label>`;
}

async function openForm(row = null, sectionId = active) {
    const section = sections[sectionId];
    editing = row;
    editingSection = sectionId;
    const needed = section.fields.filter(field => references[field]).map(field => references[field][0]);
    const missing = [...new Set(needed)].filter(name => !cache[name]);
    try {
        await Promise.all(missing.map(async name => {
            cache[name] = await api(`/api/manage/${name}`);
        }));
    } catch (error) {
        showMessage(error.message, true);
        return;
    }
    const fields = section.fields.filter(field => {
        if (["ItemCount", "Total"].includes(field)) return false;
        if (sectionId === "receipt-items" && !row) return field !== "ReceiptId";
        return !section.key.includes(field);
    });
    $("#edit-title").textContent = sectionId === "receipt-items"
        ? row ? "Змінити позицію чека" : `Додати книгу до чека №${openedReceipt}`
        : row ? `Змінити запис: ${section.title.toLocaleLowerCase("uk")}` : `Додати запис: ${section.title.toLocaleLowerCase("uk")}`;
    $("#edit-message").hidden = true;
    $("#edit-fields").innerHTML = fields.map(field => fieldInput(field, row?.[field], section.required.includes(field))).join("");
    if (!row && sectionId === "receipt-items") {
        $("#edit-BookId").addEventListener("change", () => {
            const book = (cache.books || []).find(item => item.BookId === Number($("#edit-BookId").value));
            if (book) $("#edit-UnitPrice").value = book.Price;
        });
    }
    $("#edit-dialog").showModal();
}

async function refreshCore() {
    const section = sections[active];
    data = await api(section.path || `/api/manage/${active}`);
    if (section.key) cache[active] = data;
    renderTable();
}

function showReceiptMessage(text, isError = false) {
    const box = $("#receipt-message");
    box.textContent = text;
    box.classList.toggle("error", isError);
    box.hidden = false;
}

async function refreshReceipt() {
    const [receipts, items] = await Promise.all([
        api("/api/manage/receipts"),
        api(`/api/manage/receipts/${openedReceipt}/items`)
    ]);
    cache.receipts = receipts;
    receiptItems = items;
    const receipt = (cache.receipts || []).find(row => row.ReceiptId === openedReceipt);
    if (!receipt) throw new Error("Цей чек уже видалено.");
    $("#receipt-title").textContent = `Чек №${openedReceipt}`;
    if (receipt) {
        $("#receipt-summary").textContent = `${receipt.SoldAt} · ${displayValue("EmployeeId", receipt.EmployeeId)} · ${money(receipt.Total)}`;
    }
    $("#receipt-items").innerHTML = receiptItems.length ? `
        <table><thead><tr><th>Книга</th><th>Кількість</th><th>Ціна</th><th>Разом</th><th>Дії</th></tr></thead>
        <tbody>${receiptItems.map(item => `
            <tr><td>${escapeHtml(item.Title)}</td><td>${escapeHtml(item.Quantity)}</td>
            <td>${money(item.UnitPrice)}</td><td>${money(item.LineTotal)}</td>
            <td class="row-actions">
                <button type="button" data-item-edit="${item.BookId}">Змінити</button>
                <button type="button" data-item-delete="${item.BookId}">Видалити</button>
            </td></tr>
        `).join("")}</tbody></table>
    ` : `<p class="empty">У цьому чеку поки немає книг.</p>`;
}

async function openReceipt(row) {
    openedReceipt = row.ReceiptId;
    $("#receipt-message").hidden = true;
    try {
        await refreshReceipt();
        $("#receipt-dialog").showModal();
    } catch (error) {
        showMessage(error.message, true);
    }
}

$("#manage-tabs").addEventListener("click", async event => {
    const button = event.target.closest("[data-section]");
    if (!button || button.dataset.section === active) return;
    active = button.dataset.section;
    await loadSection();
});

$("#table-search").addEventListener("input", renderTable);
$("#filter-column").addEventListener("change", renderTable);
$("#add-row").addEventListener("click", () => openForm());
$("#refresh-rows").addEventListener("click", loadSection);
$("#edit-close").addEventListener("click", () => $("#edit-dialog").close());
$("#edit-cancel").addEventListener("click", () => $("#edit-dialog").close());
$("#receipt-close").addEventListener("click", () => $("#receipt-dialog").close());
$("#add-item").addEventListener("click", () => openForm(null, "receipt-items"));

$("#receipt-items").addEventListener("click", async event => {
    const edit = event.target.closest("[data-item-edit]");
    if (edit) {
        const row = receiptItems.find(item => item.BookId === Number(edit.dataset.itemEdit));
        if (row) await openForm(row, "receipt-items");
        return;
    }
    const remove = event.target.closest("[data-item-delete]");
    if (!remove || !confirm("Видалити книгу з цього чека?")) return;
    try {
        await api(`/api/manage/receipt-items/${openedReceipt}-${remove.dataset.itemDelete}`, { method: "DELETE" });
        await refreshCore();
        await refreshReceipt();
        showReceiptMessage("Позицію видалено.");
    } catch (error) { showReceiptMessage(error.message, true); }
});

$("#manage-table").addEventListener("click", async event => {
    const sort = event.target.closest("[data-sort]");
    if (sort) {
        const field = sort.dataset.sort;
        sortDirection = sortField === field ? -sortDirection : 1;
        sortField = field;
        renderTable();
        return;
    }
    const receiptLink = event.target.closest("[data-open-receipt]");
    if (receiptLink) {
        await openReceipt({ ReceiptId: Number(receiptLink.dataset.openReceipt) });
        return;
    }
    const items = event.target.closest("[data-items]");
    if (items) {
        const row = data.find(item => rowKey(item) === items.dataset.items);
        if (row) await openReceipt(row);
        return;
    }
    const edit = event.target.closest("[data-edit]");
    if (edit) {
        const row = data.find(item => rowKey(item) === edit.dataset.edit);
        if (row) await openForm(row);
        return;
    }
    const remove = event.target.closest("[data-delete]");
    if (!remove) return;
    if (!confirm("Видалити цей запис? Пов'язані записи можуть заборонити видалення.")) return;
    try {
        await api(`/api/manage/${active}/${remove.dataset.delete}`, { method: "DELETE" });
        await refreshCore();
        showMessage("Запис видалено.");
    } catch (error) { showMessage(error.message, true); }
});

$("#edit-form").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#edit-save");
    button.disabled = true;
    const payload = {};
    for (const [field, raw] of new FormData(event.target)) {
        if (raw === "" && !editing) continue;
        const numberField = ["DepartmentId", "PublisherId", "EmployeeId", "BookId", "ReceiptId", "PublicationYear", "Price", "InStock", "Quantity", "UnitPrice"].includes(field);
        const value = raw === "" ? null : numberField ? Number(raw) : raw;
        if (editing) {
            const previous = editing[field];
            let same;
            if (field === "SoldAt") {
                same = value === String(previous).replace(" ", "T").slice(0, 19);
            } else if (numberField && value !== null && previous !== null) {
                same = value === Number(previous);
            } else {
                same = value === previous;
            }
            if (same) continue;
        }
        payload[field] = value;
    }
    if (editing && !Object.keys(payload).length) {
        $("#edit-dialog").close();
        button.disabled = false;
        if (editingSection === "receipt-items") showReceiptMessage("Змін немає.");
        else showMessage("Змін немає.");
        return;
    }
    if (editingSection === "receipt-items" && !editing) payload.ReceiptId = openedReceipt;
    try {
        const path = `/api/manage/${editingSection}${editing ? `/${rowKey(editing, editingSection)}` : ""}`;
        await api(path, { method: editing ? "PUT" : "POST", body: JSON.stringify(payload) });
        $("#edit-dialog").close();
        await refreshCore();
        if (editingSection === "receipt-items") {
            await refreshReceipt();
            showReceiptMessage(editing ? "Позицію оновлено." : "Книгу додано до чека.");
        } else {
            showMessage(editing ? "Запис оновлено." : "Запис додано.");
        }
    } catch (error) {
        showEditError(error.message);
    } finally { button.disabled = false; }
});

loadSection();