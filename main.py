from __future__ import annotations

import os
from contextlib import closing
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import pyodbc
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent
app = FastAPI(title="Open Shelf", version="1.0.0")
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


def connect() -> pyodbc.Connection:
    server = os.getenv("SQL_SERVER", ".")
    database = os.getenv("SQL_DATABASE", "OpenShelf")
    driver = os.getenv("ODBC_DRIVER", "ODBC Driver 18 for SQL Server")
    connection_string = (
        f"DRIVER={{{driver}}};SERVER={server};DATABASE={database};"
        "Trusted_Connection=yes;TrustServerCertificate=yes;Connection Timeout=5;"
    )
    return pyodbc.connect(connection_string)


def row_dict(cursor: pyodbc.Cursor, row: pyodbc.Row) -> dict[str, Any]:
    names = [column[0] for column in cursor.description]
    result: dict[str, Any] = {}
    for name, value in zip(names, row):
        if isinstance(value, Decimal):
            result[name] = str(value)
        elif isinstance(value, (datetime, date)):
            result[name] = value.isoformat(sep=" ") if isinstance(value, datetime) else value.isoformat()
        else:
            result[name] = value
    return result


def rows(cursor: pyodbc.Cursor) -> list[dict[str, Any]]:
    return [row_dict(cursor, row) for row in cursor.fetchall()]


def sql_error(exc: pyodbc.Error) -> HTTPException:
    message = str(exc)
    if "2627" in message or "2601" in message:
        return HTTPException(status_code=409, detail="Запис із таким значенням уже існує.")
    if "547" in message and "CK_" in message:
        return HTTPException(status_code=400, detail="Значення не відповідає правилам заповнення.")
    if "547" in message:
        return HTTPException(status_code=409, detail="Операцію забороняють зв'язки або обмеження даних.")
    if any(code in message for code in ("515", "8114", "245", "2628", "8152", "8115")):
        return HTTPException(status_code=400, detail="Перевірте заповнені поля та їхній формат.")
    user_messages = {
        "50002": "Кількість має бути додатною.",
        "50003": "Працівника не знайдено.",
        "50012": "Відсоток знижки має бути від 0 до 99,99.",
        "50013": "Відділ не знайдено.",
        "50016": "Книгу не знайдено.",
        "50017": "Недостатньо примірників на складі.",
    }
    for code, text in user_messages.items():
        if code in message:
            return HTTPException(status_code=400, detail=text)
    return HTTPException(status_code=503, detail="Сервіс тимчасово недоступний.")


@app.get("/", include_in_schema=False)
def home() -> FileResponse:
    return FileResponse(ROOT / "static" / "index.html")


@app.get("/tools", include_in_schema=False)
def tools_page() -> FileResponse:
    return FileResponse(ROOT / "static" / "tools.html")


@app.get("/discover", include_in_schema=False)
def old_discover() -> RedirectResponse:
    return RedirectResponse(url="/tools", status_code=308)


@app.get("/manage", include_in_schema=False)
def manage() -> FileResponse:
    return FileResponse(ROOT / "static" / "manage.html")


@app.get("/favicon.ico", include_in_schema=False)
def favicon() -> FileResponse:
    return FileResponse(ROOT / "static" / "favicon.ico", media_type="image/x-icon")


@app.get("/api/health")
def health() -> dict[str, str]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT DB_NAME()")
            return { "database": cursor.fetchone()[0], "status": "ok" }
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/departments")
def departments() -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT DepartmentId, Name, Information "
                "FROM dbo.Departments ORDER BY DepartmentId"
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/employees")
def employees() -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT EmployeeId, DepartmentId, FullName "
                "FROM dbo.Employees ORDER BY EmployeeId"
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/books")
def books(department_id: int | None = Query(default=None, ge=1)) -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT b.BookId, b.Title, b.Price, b.InStock, b.DepartmentId,
                       d.Name AS DepartmentName, p.Name AS PublisherName,
                       b.AuthorName AS Author
                FROM dbo.Books b
                JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId
                JOIN dbo.Publishers p ON p.PublisherId = b.PublisherId
                WHERE (? IS NULL OR b.DepartmentId = ?)
                ORDER BY b.BookId
                """,
                department_id,
                department_id,
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/books/{book_id}")
def book_detail(book_id: int) -> dict[str, Any]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """
                SELECT b.BookId, b.Title, b.PublicationYear,
                       b.Price, b.InStock, b.Description, b.DepartmentId,
                       d.Name AS DepartmentName, p.Name AS PublisherName,
                       b.AuthorName AS Author
                FROM dbo.Books b
                JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId
                JOIN dbo.Publishers p ON p.PublisherId = b.PublisherId
                WHERE b.BookId = ?
                """,
                book_id,
            )
            row = cursor.fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Книгу не знайдено.")
            detail = row_dict(cursor, row)
            cursor.execute(
                """
                SELECT r.ReceiptId, r.SoldAt, e.FullName AS EmployeeName,
                       ri.Quantity, ri.UnitPrice,
                       CAST(ri.Quantity * ri.UnitPrice AS decimal(12,2)) AS LineTotal
                FROM dbo.ReceiptItems ri
                JOIN dbo.Receipts r ON r.ReceiptId = ri.ReceiptId
                JOIN dbo.Employees e ON e.EmployeeId = r.EmployeeId
                WHERE ri.BookId = ? ORDER BY r.SoldAt DESC, r.ReceiptId DESC
                """,
                book_id,
            )
            detail["Sales"] = rows(cursor)
            return detail
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/functions/cheap-books")
def cheap_books(max_price: Decimal = Query(default=Decimal("300.00"), gt=0)) -> dict[str, Any]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT dbo.fn_CountBooksCheaperThan(?)", max_price)
            return {"max_price": str(max_price), "count": cursor.fetchone()[0]}
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/functions/below-average-price")
def below_average_price() -> dict[str, int]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT dbo.fn_BooksBelowAveragePrice()")
            return {"count": cursor.fetchone()[0]}
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/functions/department-books")
def department_books(department_id: int = Query(ge=1)) -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM dbo.fn_BooksByDepartment(?) ORDER BY BookId", department_id)
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/functions/top-receipts-by-publisher")
def top_receipts_by_publisher(publisher_name: str = Query(min_length=1)) -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT ReceiptId, CopiesSold, Information "
                "FROM dbo.fn_TopReceiptsByPublisher(?) ORDER BY ReceiptId",
                publisher_name,
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


class SaleInput(BaseModel):
    book_id: int = Field(gt=0)
    employee_id: int = Field(gt=0)
    quantity: int = Field(gt=0)


@app.post("/api/sales", status_code=201)
def create_sale(payload: SaleInput) -> dict[str, Any]:
    try:
        with closing(connect()) as conn:
            try:
                cursor = conn.cursor()
                cursor.execute(
                    """
                    DECLARE @NewReceiptId int;
                    EXEC dbo.usp_SellBook
                        @BookId = ?, @EmployeeId = ?, @Quantity = ?,
                        @ReceiptId = @NewReceiptId OUTPUT;
                    """,
                    payload.book_id,
                    payload.employee_id,
                    payload.quantity,
                )
                result = row_dict(cursor, cursor.fetchone())
                conn.commit()
                return result
            except Exception:
                conn.rollback()
                raise
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


class DiscountInput(BaseModel):
    department_id: int = Field(gt=0)
    percent: Decimal = Field(ge=0, lt=100, decimal_places=2)


@app.post("/api/discounts")
def discount_department_books(payload: DiscountInput) -> dict[str, int]:
    try:
        with closing(connect()) as conn:
            try:
                cursor = conn.cursor()
                cursor.execute(
                    "EXEC dbo.usp_DiscountDepartmentBooks @DepartmentId = ?, @Percent = ?",
                    payload.department_id,
                    payload.percent,
                )
                updated_books = cursor.fetchone()[0]
                conn.commit()
                return {"updated_books": updated_books}
            except Exception:
                conn.rollback()
                raise
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


MANAGED_TABLES = {
    "departments": ("Departments", ("DepartmentId",), ("Name", "Information"), ("Name",)),
    "publishers": ("Publishers", ("PublisherId",), ("Name", "Country"), ("Name",)),
    "employees": ("Employees", ("EmployeeId",), ("DepartmentId", "FullName", "Position"), ("DepartmentId", "FullName", "Position")),
    "books": ("Books", ("BookId",), ("Title", "AuthorName", "PublisherId", "DepartmentId", "PublicationYear", "Price", "InStock", "Description"), ("Title", "AuthorName", "PublisherId", "DepartmentId", "Price")),
    "receipts": ("Receipts", ("ReceiptId",), ("SoldAt", "EmployeeId"), ("EmployeeId",)),
    "receipt-items": ("ReceiptItems", ("ReceiptId", "BookId"), ("ReceiptId", "BookId", "Quantity", "UnitPrice"), ("ReceiptId", "BookId", "Quantity", "UnitPrice")),
}


def table_info(table_name: str) -> tuple[str, tuple[str, ...], tuple[str, ...], tuple[str, ...]]:
    if table_name not in MANAGED_TABLES:
        raise HTTPException(status_code=404, detail="Розділ не знайдено.")
    return MANAGED_TABLES[table_name]


def record_key(key: str, names: tuple[str, ...]) -> tuple[int, ...]:
    try:
        values = tuple(int(part) for part in key.split("-"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Неправильний номер запису.") from exc
    if len(values) != len(names) or any(value <= 0 for value in values):
        raise HTTPException(status_code=400, detail="Неправильний номер запису.")
    return values


def checked_values(payload: dict[str, Any], allowed: tuple[str, ...], required: tuple[str, ...] = ()) -> dict[str, Any]:
    if not payload or any(name not in allowed for name in payload):
        raise HTTPException(status_code=400, detail="Невідомі або порожні поля запису.")
    if any(name not in payload or payload[name] is None or payload[name] == "" for name in required):
        raise HTTPException(status_code=400, detail="Заповніть обов'язкові поля.")
    if any(isinstance(value, (dict, list)) for value in payload.values()):
        raise HTTPException(status_code=400, detail="Неправильний формат даних.")
    return {name: None if value == "" else value for name, value in payload.items()}


def where_key(names: tuple[str, ...]) -> str:
    return " AND ".join(f"{name} = ?" for name in names)


def require_record(cursor: pyodbc.Cursor, table: str, names: tuple[str, ...], values: tuple[int, ...]) -> None:
    cursor.execute(f"SELECT 1 FROM dbo.{table} WHERE {where_key(names)}", *values)
    if cursor.fetchone() is None:
        raise HTTPException(status_code=404, detail="Запис не знайдено.")


def adjust_stock(cursor: pyodbc.Cursor, book_id: int, change: int) -> None:
    if change > 0:
        cursor.execute(
            "UPDATE dbo.Books SET InStock = InStock - ? WHERE BookId = ? AND InStock >= ?",
            change, book_id, change,
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=400, detail="Книгу не знайдено або примірників недостатньо.")
    elif change < 0:
        cursor.execute("UPDATE dbo.Books SET InStock = InStock + ? WHERE BookId = ?", -change, book_id)


@app.get("/api/insights/receipt-item-logs")
def receipt_item_logs() -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT LogId, ReceiptId, BookId, OldQuantity, NewQuantity, ModifiedAt "
                "FROM dbo.ReceiptItemLogs ORDER BY LogId DESC"
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/insights/book-insert-attempts")
def book_insert_attempts() -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT AttemptId, Title, AttemptedAt, Reason "
                "FROM dbo.BookInsertAttemptLogs ORDER BY AttemptId DESC"
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/manage/{table_name}")
def managed_rows(table_name: str) -> list[dict[str, Any]]:
    table, keys, columns, _ = table_info(table_name)
    order = ", ".join(keys)
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            if table_name == "receipts":
                cursor.execute(
                    "SELECT r.ReceiptId, r.SoldAt, r.EmployeeId, "
                    "COUNT(ri.BookId) AS ItemCount, "
                    "CAST(COALESCE(SUM(ri.Quantity * ri.UnitPrice), 0) AS decimal(12,2)) AS Total "
                    "FROM dbo.Receipts AS r "
                    "LEFT JOIN dbo.ReceiptItems AS ri ON ri.ReceiptId = r.ReceiptId "
                    "GROUP BY r.ReceiptId, r.SoldAt, r.EmployeeId "
                    "ORDER BY r.ReceiptId"
                )
            else:
                cursor.execute(f"SELECT {', '.join(dict.fromkeys(keys + columns))} FROM dbo.{table} ORDER BY {order}")
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.get("/api/manage/receipts/{receipt_id}/items")
def receipt_items(receipt_id: int) -> list[dict[str, Any]]:
    try:
        with closing(connect()) as conn:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT ri.ReceiptId, ri.BookId, b.Title, ri.Quantity, ri.UnitPrice, "
                "CAST(ri.Quantity * ri.UnitPrice AS decimal(12,2)) AS LineTotal "
                "FROM dbo.ReceiptItems AS ri "
                "JOIN dbo.Books AS b ON b.BookId = ri.BookId "
                "WHERE ri.ReceiptId = ? ORDER BY ri.BookId",
                receipt_id,
            )
            return rows(cursor)
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc


@app.post("/api/manage/{table_name}", status_code=201)
def create_managed_row(table_name: str, payload: dict[str, Any]) -> dict[str, bool]:
    table, _, columns, required = table_info(table_name)
    values = checked_values(payload, columns, required)
    if table_name == "receipt-items" and (not isinstance(values["Quantity"], int) or values["Quantity"] <= 0):
        raise HTTPException(status_code=400, detail="Кількість має бути додатним цілим числом.")
    weekend_attempt = False
    try:
        with closing(connect()) as conn:
            try:
                cursor = conn.cursor()
                if table_name == "books":
                    cursor.execute("SELECT CASE WHEN DATEDIFF(day, '19000101', GETDATE()) % 7 IN (5, 6) THEN 1 ELSE 0 END")
                    weekend_attempt = bool(cursor.fetchone()[0])
                if table_name == "receipt-items":
                    adjust_stock(cursor, int(values["BookId"]), int(values["Quantity"]))
                if table_name == "departments":
                    cursor.execute(
                        "EXEC dbo.usp_AddDepartment @Name = ?, @Information = ?",
                        values["Name"], values.get("Information"),
                    )
                else:
                    names = tuple(values)
                    cursor.execute(
                        f"INSERT INTO dbo.{table} ({', '.join(names)}) VALUES ({', '.join('?' for _ in names)})",
                        *(values[name] for name in names),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc
    if weekend_attempt:
        raise HTTPException(status_code=400, detail="У вихідний книгу не додано. Спробу записано в журналі.")
    return {"ok": True}


@app.put("/api/manage/{table_name}/{key}")
def update_managed_row(table_name: str, key: str, payload: dict[str, Any]) -> dict[str, bool]:
    table, keys, columns, _ = table_info(table_name)
    key_values = record_key(key, keys)
    allowed = tuple(name for name in columns if name not in keys)
    values = checked_values(payload, allowed)
    if table_name == "receipt-items" and "Quantity" in values:
        if not isinstance(values["Quantity"], int) or values["Quantity"] <= 0:
            raise HTTPException(status_code=400, detail="Кількість має бути додатним цілим числом.")
    try:
        with closing(connect()) as conn:
            try:
                cursor = conn.cursor()
                if table_name == "receipt-items":
                    cursor.execute(
                        "SELECT Quantity FROM dbo.ReceiptItems WITH (UPDLOCK, HOLDLOCK) "
                        "WHERE ReceiptId = ? AND BookId = ?", *key_values,
                    )
                    old = cursor.fetchone()
                    if old is None:
                        raise HTTPException(status_code=404, detail="Запис не знайдено.")
                    if "Quantity" in values:
                        adjust_stock(cursor, key_values[1], int(values["Quantity"]) - old[0])
                else:
                    require_record(cursor, table, keys, key_values)
                names = tuple(values)
                cursor.execute(
                    f"UPDATE dbo.{table} SET {', '.join(f'{name} = ?' for name in names)} "
                    f"WHERE {where_key(keys)}",
                    *(values[name] for name in names), *key_values,
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc
    return {"ok": True}


@app.delete("/api/manage/{table_name}/{key}")
def delete_managed_row(table_name: str, key: str) -> dict[str, bool]:
    table, keys, _, _ = table_info(table_name)
    key_values = record_key(key, keys)
    try:
        with closing(connect()) as conn:
            try:
                cursor = conn.cursor()
                if table_name == "receipt-items":
                    cursor.execute(
                        "SELECT Quantity FROM dbo.ReceiptItems WITH (UPDLOCK, HOLDLOCK) "
                        "WHERE ReceiptId = ? AND BookId = ?", *key_values,
                    )
                    old = cursor.fetchone()
                    if old is None:
                        raise HTTPException(status_code=404, detail="Запис не знайдено.")
                    cursor.execute("DELETE FROM dbo.ReceiptItems WHERE ReceiptId = ? AND BookId = ?", *key_values)
                    adjust_stock(cursor, key_values[1], -old[0])
                else:
                    require_record(cursor, table, keys, key_values)
                    cursor.execute(f"DELETE FROM dbo.{table} WHERE {where_key(keys)}", *key_values)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    except pyodbc.Error as exc:
        raise sql_error(exc) from exc
    return {"ok": True}