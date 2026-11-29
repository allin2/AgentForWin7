#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <string>
#include <string_view>
#include <type_traits>
#include <vector>

#include "public/fpdf_text.h"
#include "public/fpdfview.h"

namespace {

constexpr long kMaxInputBytes = 4 * 1024 * 1024;
constexpr int kMaxPages = 256;
constexpr int kMaxPageCharacters = 16 * 1024;
constexpr int kMaxDocumentCharacters = 96 * 1024;
constexpr int kMinimumTextCharacters = 8;

struct PdfiumLibrary {
    PdfiumLibrary() { FPDF_InitLibrary(); }
    ~PdfiumLibrary() { FPDF_DestroyLibrary(); }
};

int Error(const char* code, int exit_code) {
    std::fputs(code, stderr);
    std::fputc('\n', stderr);
    return exit_code;
}

template <typename Handle, auto Close>
using PdfHandle = std::unique_ptr<std::remove_pointer_t<Handle>, decltype(Close)>;

bool IsWhitespace(unsigned int value) {
    return value <= 0x20 || value == 0x7f || value == 0xa0 || value == 0x1680 ||
           (value >= 0x2000 && value <= 0x200f) || (value >= 0x2028 && value <= 0x202f) ||
           (value >= 0x205f && value <= 0x206f) || value == 0x3000 || value == 0xfeff;
}

bool IsText(unsigned int value) {
    if (IsWhitespace(value)) return false;
    if (value < 0x80) {
        return (value >= '0' && value <= '9') || (value >= 'A' && value <= 'Z') ||
               (value >= 'a' && value <= 'z');
    }
    return value >= 0xa1 && value <= 0x10ffff && value != 0xfffd &&
           !(value >= 0xd800 && value <= 0xf8ff);
}

void AppendJsonCharacter(std::string& output, unsigned int value) {
    switch (value) {
        case '"': output.append("\\\""); return;
        case '\\': output.append("\\\\"); return;
        case '\r': output.append("\\r"); return;
        case '\n': output.append("\\n"); return;
        case '\t': output.append("\\t"); return;
        default: break;
    }
    if (value < 0x20 || value == 0x7f) return;
    if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) value = 0xfffd;
    if (value <= 0x7f) {
        output.push_back(static_cast<char>(value));
    } else if (value <= 0x7ff) {
        output.push_back(static_cast<char>(0xc0 | (value >> 6)));
        output.push_back(static_cast<char>(0x80 | (value & 0x3f)));
    } else if (value <= 0xffff) {
        output.push_back(static_cast<char>(0xe0 | (value >> 12)));
        output.push_back(static_cast<char>(0x80 | ((value >> 6) & 0x3f)));
        output.push_back(static_cast<char>(0x80 | (value & 0x3f)));
    } else {
        output.push_back(static_cast<char>(0xf0 | (value >> 18)));
        output.push_back(static_cast<char>(0x80 | ((value >> 12) & 0x3f)));
        output.push_back(static_cast<char>(0x80 | ((value >> 6) & 0x3f)));
        output.push_back(static_cast<char>(0x80 | (value & 0x3f)));
    }
}

struct Box {
    double left = 0;
    double right = 0;
    double bottom = 0;
    double top = 0;

    bool Read(FPDF_TEXTPAGE page, int index) {
        return FPDFText_GetCharBox(page, index, &left, &right, &bottom, &top) &&
               std::isfinite(left) && std::isfinite(right) && std::isfinite(bottom) &&
               std::isfinite(top) && right > left && top > bottom;
    }

    bool StartsColumnAfter(const Box& previous) const {
        const double height = std::max(top - bottom, previous.top - previous.bottom);
        const double overlap = std::min(top, previous.top) - std::max(bottom, previous.bottom);
        return overlap >= height * 0.5 && left - previous.right >= std::max(12.0, height * 2);
    }
};

bool AppendPage(std::string& output, FPDF_TEXTPAGE page, int count) {
    const auto first = output.size();
    Box previous;
    bool has_previous = false;
    int text_characters = 0;
    for (int index = 0; index < count; ++index) {
        const unsigned int value = FPDFText_GetUnicode(page, index);
        if (value == '\r' || value == '\n' || value == '\t') has_previous = false;
        if (!IsWhitespace(value)) {
            Box current;
            const bool has_current = current.Read(page, index);
            if (has_previous && has_current && current.StartsColumnAfter(previous)) {
                while (output.size() > first && output.back() == ' ') output.pop_back();
                AppendJsonCharacter(output, '\t');
            }
            previous = current;
            has_previous = has_current;
        }
        text_characters += IsText(value) ? 1 : 0;
        AppendJsonCharacter(output, value);
    }
    return text_characters >= kMinimumTextCharacters;
}

int ExtractPdf() {
    std::unique_ptr<std::FILE, decltype(&std::fclose)> file(std::fopen("input.pdf", "rb"), &std::fclose);
    if (!file || std::fseek(file.get(), 0, SEEK_END) != 0) return Error("A9_PDF_INPUT_UNREADABLE", 3);
    const long length = std::ftell(file.get());
    if (length <= 0) return Error("A9_PDF_INVALID", 3);
    if (length > kMaxInputBytes) return Error("A9_PDF_INPUT_LIMIT", 5);
    std::rewind(file.get());
    std::vector<char> input(static_cast<size_t>(length));
    if (std::fread(input.data(), 1, input.size(), file.get()) != input.size()) {
        return Error("A9_PDF_INPUT_UNREADABLE", 3);
    }
    file.reset();
    PdfiumLibrary library;
    const PdfHandle<FPDF_DOCUMENT, &FPDF_CloseDocument> document(
        FPDF_LoadMemDocument64(input.data(), input.size(), nullptr), &FPDF_CloseDocument);
    if (!document) {
        const auto error = FPDF_GetLastError();
        if (error == FPDF_ERR_PASSWORD || error == FPDF_ERR_SECURITY) return Error("A9_PDF_ENCRYPTED_UNSUPPORTED", 4);
        return Error("A9_PDF_INVALID", 3);
    }
    const int pages = FPDF_GetPageCount(document.get());
    if (pages <= 0) return Error("A9_PDF_INVALID", 3);
    if (pages > kMaxPages) return Error("A9_PDF_INPUT_LIMIT", 5);
    std::string output = "{\"schemaVersion\":1,\"pages\":[";
    int total_characters = 0;
    bool usable_text = false;
    for (int index = 0; index < pages; ++index) {
        const PdfHandle<FPDF_PAGE, &FPDF_ClosePage> page(FPDF_LoadPage(document.get(), index), &FPDF_ClosePage);
        if (!page) return Error("A9_PDF_INVALID", 3);
        const PdfHandle<FPDF_TEXTPAGE, &FPDFText_ClosePage> text(FPDFText_LoadPage(page.get()), &FPDFText_ClosePage);
        if (!text) return Error("A9_PDF_INVALID", 3);
        const int count = FPDFText_CountChars(text.get());
        if (count < 0) return Error("A9_PDF_INVALID", 3);
        if (count > kMaxPageCharacters || count > kMaxDocumentCharacters - total_characters) {
            return Error("A9_PDF_INPUT_LIMIT", 5);
        }
        total_characters += count;
        if (index) output.push_back(',');
        output += "{\"page\":" + std::to_string(index + 1) + ",\"text\":\"";
        const bool page_has_text = AppendPage(output, text.get(), count);
        usable_text = usable_text || page_has_text;
        output += "\"}";
    }
    if (!usable_text) return Error("A9_PDF_SCANNED_UNSUPPORTED", 6);
    output += "]}\n";
    if (std::fwrite(output.data(), 1, output.size(), stdout) != output.size() || std::fflush(stdout) != 0) {
        return Error("A9_PDF_OUTPUT_FAILED", 7);
    }
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    if (argc != 2 || std::string_view(argv[1]) != "--text-v1") return Error("A9_PDF_REQUEST_INVALID", 2);
    return ExtractPdf();
}
