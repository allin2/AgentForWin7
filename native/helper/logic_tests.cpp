/**
 * helper/logic_tests.cpp — Platform-neutral unit tests for the D-013 helper.
 *
 * Covers the protocol contract without Win32:
 *   - JSON parser: full request, Unicode (Chinese), escapes, invalid input,
 *     depth bomb, trailing garbage.
 *   - ParseJsonConfig mapping incl. bounds clamping.
 *   - argv command-line quoting plus v2 cmd.exe verbatim payload preservation.
 *   - Path-shape classification: absolute vs bare/UNC/device/drive-relative/
 *     trailing-dot paths.
 *   - Allow-list: direct System32 tools only, canonical absolute path required,
 *     System32evil/subdir rejection, cmd.exe /d /s /c and /k rejection,
 *     non-whitelisted executables (C06).
 *   - ACL policy: per-run-root containment (boundary-safe) + ValidateAclPolicy.
 *   - Result rendering: exitCode/base64/truncation/tokenAudit/aclChanges fields.
 *
 * Build & run (macOS/Linux build host):
 *   cmake -S helper -B helper/build-mac -DCMAKE_BUILD_TYPE=Release
 *   cmake --build helper/build-mac --target logic_tests
 *   ./helper/build-mac/logic_tests
 */

#include <algorithm>
#include <atomic>
#include <cassert>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "argv_builder.h"
#include "helper.h"
#include "json_parser.h"
#include "stream_writer.h"
#include "whitelist.h"

using namespace spike02;

static int gFailures = 0;

#define CHECK(cond)                                                      \
    do {                                                                 \
        if (!(cond)) {                                                   \
            std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
            ++gFailures;                                                 \
        }                                                                \
    } while (0)

static void TestTokenGroupsSizeProbe() {
    // v19 regression: a normal source token can return only the four-byte
    // GroupCount header for an empty TokenRestrictedSids list.
    CHECK(TokenGroupsSizeProbeAccepted(false, kWinErrorInsufficientBuffer, 4, 4));
    CHECK(TokenGroupsSizeProbeAccepted(true, 0, 4, 4));

    // No readable GroupCount header, or an unrelated Win32 failure, must stay
    // fail-closed.
    CHECK(!TokenGroupsSizeProbeAccepted(false, kWinErrorInsufficientBuffer, 3, 4));
    CHECK(!TokenGroupsSizeProbeAccepted(false, 5, 4, 4));
    CHECK(!TokenGroupsSizeProbeAccepted(false, 0, 4, 4));
}

static void TestHostJobLaunchPolicy() {
    CHECK(DecideHostJobLaunchMode(true, false, false, 0) == HostJobLaunchMode::NoHostJob);
    CHECK(DecideHostJobLaunchMode(true, true, true, kJobLimitBreakawayOk) ==
          HostJobLaunchMode::ExplicitBreakaway);
    CHECK(DecideHostJobLaunchMode(true, true, true, kJobLimitSilentBreakawayOk) ==
          HostJobLaunchMode::SilentBreakaway);
    CHECK(DecideHostJobLaunchMode(true, true, true,
                                  kJobLimitBreakawayOk | kJobLimitSilentBreakawayOk) ==
          HostJobLaunchMode::SilentBreakaway);
    CHECK(DecideHostJobLaunchMode(true, true, true, 0) == HostJobLaunchMode::Blocked);
    CHECK(DecideHostJobLaunchMode(false, false, false, 0) == HostJobLaunchMode::ProbeFailed);
    CHECK(DecideHostJobLaunchMode(true, true, false, 0) == HostJobLaunchMode::ProbeFailed);
}

static void TestJsonParser() {
    // Full valid request with Chinese + spaces.
    const std::string request =
        "{\"requestId\":\"c03-boundary\",\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\","
        "\"argv\":[\"/d\",\"/s\",\"/c\",\"echo 中文 路径\"],"
        "\"workingDirectory\":\"C:\\\\工作 区\\\\子目录\",\"timeoutMs\":12345,\"maxOutputSize\":2048,"
        "\"allowNetwork\":false,\"allowedDirectories\":[\"C:\\\\工作 区\"],"
        "\"protectedDirectories\":[\"C:\\\\外部\"]}";
    JsonValue root;
    std::string error;
    CHECK(JsonParse(request, &root, &error));
    CHECK(root.type == JsonValue::Type::Object);

    const JsonValue* executable = JsonObjectGet(root, L"executable");
    CHECK(executable && executable->type == JsonValue::Type::String);
    CHECK(executable->str == L"C:\\Windows\\System32\\cmd.exe");

    const JsonValue* argv = JsonObjectGet(root, L"argv");
    CHECK(argv && argv->type == JsonValue::Type::Array && argv->array.size() == 4);
    CHECK(argv->array[3].str == L"echo 中文 路径");

    const JsonValue* cwd = JsonObjectGet(root, L"workingDirectory");
    CHECK(cwd && cwd->str == L"C:\\工作 区\\子目录");

    const JsonValue* timeout = JsonObjectGet(root, L"timeoutMs");
    CHECK(timeout && JsonAsInt(*timeout, 0) == 12345);

    const JsonValue* network = JsonObjectGet(root, L"allowNetwork");
    CHECK(network && JsonAsBool(*network, true) == false);

    const JsonValue* protectedDirs = JsonObjectGet(root, L"protectedDirectories");
    CHECK(protectedDirs && protectedDirs->array.size() == 1 &&
          protectedDirs->array[0].str == L"C:\\外部");

    // Escapes.
    CHECK(JsonParse("\"a\\\"b\\\\c\\/d\\b\\f\\n\\r\\t\"", &root, &error));
    CHECK(root.type == JsonValue::Type::String && root.str == L"a\"b\\c/d\b\f\n\r\t");

    // \uXXXX and surrogate pairs.
    CHECK(JsonParse("\"\\u4e2d\\u6587\\ud83d\\ude00\"", &root, &error));
    CHECK(root.str.size() == 4 && root.str[0] == 0x4E2D && root.str[1] == 0x6587);

    // Invalid inputs must fail.
    CHECK(!JsonParse("{", &root, &error));
    CHECK(!JsonParse("{\"a\":}", &root, &error));
    CHECK(!JsonParse("{\"a\":1} trailing", &root, &error));
    CHECK(!JsonParse("{\"a\":\"\\x\"}", &root, &error));
    CHECK(!JsonParse("[1,2,3", &root, &error));
    CHECK(!JsonParse("nul", &root, &error));

    // Depth bomb.
    std::string bomb;
    for (int i = 0; i < 200; ++i) bomb += "[";
    CHECK(!JsonParse(bomb, &root, &error));

    // Utf8ToUtf16 round trip.
    CHECK(Utf8ToUtf16("中文路径") == std::wstring(L"中文路径"));
    CHECK(Utf8ToUtf16("plain-ascii") == std::wstring(L"plain-ascii"));
}

static void TestParseJsonConfig() {
    ProcessConfig config;
    std::string error;

    const std::string valid =
        "{\"schema_version\":1,\"requestId\":\"r1\",\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\","
        "\"argv\":[\"/d\",\"/s\",\"/c\",\"dir\"],\"timeoutMs\":5000,\"maxOutputSize\":1024}";
    CHECK(ParseJsonConfig(valid, &config, &error));
    CHECK(config.requestId == L"r1");
    CHECK(config.executable == L"C:\\Windows\\System32\\cmd.exe");
    CHECK(config.argv.size() == 4 && config.argv[3] == L"dir");
    CHECK(config.timeoutMs == 5000);
    CHECK(config.maxOutputSize == 1024);
    CHECK(config.allowNetwork == false);

    // Defaults + clamping (fresh config: struct default member initializers).
    ProcessConfig minimalConfig;
    const std::string minimal = "{\"schema_version\":1,\"requestId\":\"minimal\",\"executable\":\"cmd.exe\",\"argv\":[]}";
    CHECK(ParseJsonConfig(minimal, &minimalConfig, &error));
    CHECK(minimalConfig.timeoutMs == kDefaultTimeoutMs);
    CHECK(minimalConfig.maxOutputSize == kMaxOutputSizeDefault);
    CHECK(minimalConfig.workingDirectory.empty());

    const std::string clamped =
        "{\"schema_version\":1,\"requestId\":\"clamped\",\"executable\":\"cmd.exe\",\"argv\":[],\"timeoutMs\":999999999,\"maxOutputSize\":10}";
    CHECK(ParseJsonConfig(clamped, &config, &error));
    CHECK(config.timeoutMs == 3600000);
    CHECK(config.maxOutputSize == 1024);

    // aclPolicy parsing.
    ProcessConfig policyConfig;
    const std::string withPolicy =
        "{\"schema_version\":1,\"requestId\":\"p1\",\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\","
        "\"argv\":[\"/d\",\"/s\",\"/c\",\"dir\"],"
        "\"aclPolicy\":{\"acceptanceRoot\":\"C:\\\\acc\",\"perRunRoot\":\"C:\\\\acc\\\\A1\\\\generated\"}}";
    CHECK(ParseJsonConfig(withPolicy, &policyConfig, &error));
    CHECK(policyConfig.aclPolicy.valid);
    CHECK(policyConfig.aclPolicy.acceptanceRoot == L"C:\\acc");
    CHECK(policyConfig.aclPolicy.perRunRoot == L"C:\\acc\\A1\\generated");

    // Malformed aclPolicy rejected.
    CHECK(!ParseJsonConfig("{\"schema_version\":1,\"requestId\":\"bad-policy\",\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\",\"argv\":[],\"aclPolicy\":{}}",
                           &config, &error));
    CHECK(!ParseJsonConfig("{\"schema_version\":1,\"requestId\":\"bad-policy\",\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\",\"argv\":[],\"aclPolicy\":\"nope\"}",
                           &config, &error));

    const std::string validV2 =
        "{\"schemaVersion\":2,\"requestId\":\"v2-none\","
        "\"profileId\":\"a9-trusted-shell-current-user-v1\","
        "\"executable\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\","
        "\"argv\":[\"/d\",\"/s\",\"/c\",\"echo ok\"],\"shellKind\":\"cmd\","
        "\"shellPath\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\","
        "\"shellVersion\":\"6.1.7601\","
        "\"shellIdentity\":\"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\","
        "\"shellSource\":\"automatic\",\"command\":\"echo ok\","
        "\"cwd\":\"C:\\\\工作 区\",\"envOverlay\":{\"A9_MODE\":\"alpha\"},"
        "\"maxStdoutBytes\":4096,\"maxStderrBytes\":2048,"
        "\"managed\":false,\"deadlineMode\":\"none\"}";
    ProcessConfig v2;
    CHECK(ParseJsonConfig(validV2, &v2, &error));
    CHECK(v2.schemaVersion == 2);
    CHECK(v2.profileId == L"a9-trusted-shell-current-user-v1");
    CHECK(v2.deadlineEnabled == false && v2.idleDeadlineEnabled == false);
    CHECK(v2.envOverlay.size() == 1 && v2.envOverlay[0].first == L"A9_MODE");
    CHECK(v2.maxStdoutBytes == 4096 && v2.maxStderrBytes == 2048);

    std::string validV3 = validV2;
    validV3.replace(validV3.find("schemaVersion\":2"), std::strlen("schemaVersion\":2"), "schemaVersion\":3");
    validV3.replace(validV3.find("current-user-v1"), std::strlen("current-user-v1"), "current-user-v2");
    validV3 = validV3.substr(0, validV3.size() - 1) + ",\"outputEncoding\":{\"stdout\":\"utf-8\",\"stderr\":\"cp936\"}}";
    ProcessConfig v3;
    CHECK(ParseJsonConfig(validV3, &v3, &error));
    CHECK(v3.schemaVersion == 3 && v3.stdoutEncoding == L"utf-8");
    CHECK(!ParseJsonConfig(validV3.substr(0, validV3.size() - 1) + ",\"unknown\":true}", &v3, &error));

    const auto replaced = [](std::string input, const std::string& prior, const std::string& next) {
        return input.replace(input.find(prior), prior.size(), next);
    };
    const auto python = replaced(replaced(replaced(validV3, "\"shellKind\":\"cmd\"", "\"shellKind\":\"python\""),
        "\"shellSource\":\"automatic\"", "\"shellSource\":\"package_fixed\""), "\"A9_MODE\":\"alpha\"", "");
    ProcessConfig office;
    CHECK(ParseJsonConfig(python, &office, &error));
    CHECK(office.envOverlay.size() == 1 && office.envOverlay[0].first == L"PYTHONUTF8" && office.envOverlay[0].second == L"1");
    CHECK(!ParseJsonConfig(replaced(python, "\"managed\":false", "\"managed\":true"), &office, &error));
    CHECK(error == "packaged program requires foreground execution");
    CHECK(!ParseJsonConfig(replaced(python, "\"envOverlay\":{}", "\"envOverlay\":{\"A9_MODE\":\"D013_FORBIDDEN_OVERLAY_VALUE\"}"), &office, &error));
    CHECK(error == "packaged program requires an empty environment overlay");
    CHECK(!ParseJsonConfig(replaced(python, "\"shellSource\":\"package_fixed\"", "\"shellSource\":\"workspace_explicit\""), &office, &error));
    CHECK(error == "packaged program requires package_fixed shell source");
    const auto v2Office = replaced(replaced(python.substr(0, python.find(",\"outputEncoding\"")) + "}",
        "\"schemaVersion\":3", "\"schemaVersion\":2"), "current-user-v2", "current-user-v1");
    CHECK(!ParseJsonConfig(v2Office, &office, &error));
    CHECK(error == "packaged program requires protocol v3");
    const auto pdf = replaced(replaced(python, "\"shellKind\":\"python\"", "\"shellKind\":\"pdf\""),
        "\"stderr\":\"cp936\"", "\"stderr\":\"utf-8\"");
    CHECK(ParseJsonConfig(pdf, &office, &error));
    CHECK(office.envOverlay.empty());
    CHECK(!ParseJsonConfig(replaced(pdf, "\"stdout\":\"utf-8\"", "\"stdout\":\"cp936\""), &office, &error));
    CHECK(error == "packaged PDF requires UTF-8 output");

    // v2 is exact and fail-closed: downgrade spelling, unknown fields,
    // duplicate fields, deadline coercion and secret/control env are rejected.
    CHECK(!ParseJsonConfig("{\"schema_version\":2,\"requestId\":\"downgrade\"}", &config, &error));
    CHECK(!ParseJsonConfig(validV2.substr(0, validV2.size() - 1) + ",\"unknown\":true}", &config, &error));
    CHECK(!ParseJsonConfig(validV2.substr(0, validV2.size() - 1) + ",\"requestId\":\"duplicate\"}", &config, &error));
    std::string badDeadline = validV2;
    badDeadline.insert(badDeadline.size() - 1, ",\"timeoutMs\":5000");
    CHECK(!ParseJsonConfig(badDeadline, &config, &error));
    std::string secretEnv = validV2;
    const size_t envPos = secretEnv.find("\"A9_MODE\":\"alpha\"");
    secretEnv.replace(envPos, std::strlen("\"A9_MODE\":\"alpha\""),
                      "\"OPENAI_API_KEY\":\"must-not-echo\"");
    CHECK(!ParseJsonConfig(secretEnv, &config, &error));
    for (const wchar_t* forbidden : {
             L"AZURE_OPENAI_KEY", L"SERVICE_APIKEY", L"AWS_ACCESS_KEY_ID",
             L"CLIENT_CREDENTIAL", L"PRIVATEKEY", L"CUSTOM_PROVIDER_KEY", L"NODE_EXTRA_CA_CERTS",
             L"ELECTRON_LOG_FILE", L"NODE_V8_COVERAGE", L"SSLKEYLOGFILE", L"NPM_CONFIG_STRICT_SSL",
             L"NODE_DEBUG", L"NODE_DEBUG_NATIVE", L"NODE_PRESERVE_SYMLINKS", L"NODE_ICU_DATA",
             L"NODE_NO_WARNINGS", L"node_future_control"}) {
        CHECK(IsForbiddenEnvironmentName(forbidden));
        std::string rejected = validV2;
        const std::wstring name(forbidden);
        rejected.replace(envPos, std::strlen("\"A9_MODE\":\"alpha\""),
                         "\"" + std::string(name.begin(), name.end()) + "\":\"must-not-echo\"");
        CHECK(!ParseJsonConfig(rejected, &config, &error));
        CHECK(error.find("must-not-echo") == std::string::npos);
    }
    CHECK(!IsForbiddenEnvironmentName(L"A9_PROJECT_MODE"));

    // Schema violations.
    CHECK(!ParseJsonConfig("{\"argv\":[]}", &config, &error));
    CHECK(!ParseJsonConfig("{\"executable\":\"\",\"argv\":[]}", &config, &error));
    CHECK(!ParseJsonConfig("{\"executable\":\"cmd.exe\",\"argv\":\"nope\"}", &config, &error));
    CHECK(!ParseJsonConfig("[]", &config, &error));
    CHECK(!ParseJsonConfig("garbage", &config, &error));
}

static void TestCancelControl() {
    std::string error;
    CHECK(ParseCancelControl(
        "{\"schema_version\":1,\"type\":\"cancel\",\"requestId\":\"r1\"}", L"r1", 1, &error));
    CHECK(ParseCancelControl(
        "{\"schemaVersion\":2,\"type\":\"cancel\",\"requestId\":\"r2\"}", L"r2", 2, &error));
    CHECK(!ParseCancelControl(
        "{\"schema_version\":1,\"type\":\"cancel\",\"requestId\":\"stale\"}", L"r1", 1, &error));
    CHECK(!ParseCancelControl(
        "{\"schema_version\":1,\"type\":\"execute\",\"requestId\":\"r1\"}", L"r1", 1, &error));
    CHECK(!ParseCancelControl(
        "{\"schema_version\":1,\"type\":\"cancel\",\"requestId\":\"r2\"}", L"r2", 2, &error));
}

static void TestArgvBuilder() {
    CHECK(QuoteArg(L"plain") == L"plain");
    CHECK(QuoteArg(L"") == L"\"\"");
    CHECK(QuoteArg(L"has space") == L"\"has space\"");
    CHECK(QuoteArg(L"has\"quote") == L"\"has\\\"quote\"");
    CHECK(QuoteArg(L"中文 路径") == L"\"中文 路径\"");
    // Trailing backslash is literal when the argument is not quoted (the
    // parser only treats backslashes specially before a quote).
    CHECK(QuoteArg(L"end\\") == L"end\\");
    CHECK(QuoteArg(L"end\\ more") == L"\"end\\ more\"");

    // Paths without whitespace stay unquoted; args with whitespace are quoted.
    const std::wstring line = BuildCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/c", L"echo 中文 路径"});
    CHECK(line == L"C:\\Windows\\System32\\cmd.exe /d /s /c \"echo 中文 路径\"");
    const std::wstring quotedExe = BuildCommandLine(
        L"C:\\Program Files\\My Tool\\run.exe", {L"--input", L"a b"});
    CHECK(quotedExe == L"\"C:\\Program Files\\My Tool\\run.exe\" --input \"a b\"");

    const std::wstring cmdPayload =
        L"> \"%A9_D013_WORKSPACE%\\中文 空格\\cmd-current-user.txt\" "
        L"echo D013_CMD_OK & echo SECOND";
    std::wstring cmdLine;
    CHECK(BuildCmdVerbatimCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/c", cmdPayload}, cmdPayload, &cmdLine));
    CHECK(cmdLine ==
          L"C:\\Windows\\System32\\cmd.exe /d /s /c > "
          L"\"%A9_D013_WORKSPACE%\\中文 空格\\cmd-current-user.txt\" "
          L"echo D013_CMD_OK & echo SECOND");
    CHECK(cmdLine.find(L"\\\"") == std::wstring::npos);

    const std::wstring quotedPayload = L"echo \"quoted value\"";
    std::wstring cmdLineQuotedExe;
    CHECK(BuildCmdVerbatimCommandLine(
        L"C:\\Program Files\\cmd.exe",
        {L"/D", L"/S", L"/C", quotedPayload}, quotedPayload, &cmdLineQuotedExe));
    CHECK(cmdLineQuotedExe ==
          L"\"C:\\Program Files\\cmd.exe\" /d /s /c echo \"quoted value\"");

    std::wstring rejected = L"must be cleared";
    CHECK(!BuildCmdVerbatimCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/c", L"echo changed"}, L"echo ok", &rejected));
    CHECK(rejected.empty());
    CHECK(!BuildCmdVerbatimCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/k", L"echo ok"}, L"echo ok", &rejected));
    CHECK(!BuildCmdVerbatimCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/c", L""}, L"", &rejected));
    const std::wstring nulCommand(L"echo approved\0 & echo truncated", 30);
    CHECK(!BuildCmdVerbatimCommandLine(
        L"C:\\Windows\\System32\\cmd.exe",
        {L"/d", L"/s", L"/c", nulCommand}, nulCommand, &rejected));
    const std::wstring nulExecutable(L"C:\\Windows\0\\System32\\cmd.exe", 28);
    CHECK(!BuildCmdVerbatimCommandLine(
        nulExecutable, {L"/d", L"/s", L"/c", L"echo ok"}, L"echo ok", &rejected));
}

static void TestWhitelist() {
    WhitelistConfig config;
    config.system32Directory = L"C:\\Windows\\System32";

    // Direct System32 tools allowed (canonical absolute drive paths, any case).
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\cmd.exe",
                         {L"/d", L"/s", L"/c", L"dir"}, config) == WhitelistDecision::Allow);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\where.exe", {}, config) ==
          WhitelistDecision::Allow);
    CHECK(CheckWhitelist(L"C:\\WINDOWS\\SYSTEM32\\WHOAMI.EXE", {}, config) ==
          WhitelistDecision::Allow);
    CHECK(CheckWhitelist(L"c:\\windows\\system32\\findstr.exe", {}, config) ==
          WhitelistDecision::Allow);

    // Bare names are rejected (only canonical absolute paths are accepted).
    CHECK(CheckWhitelist(L"cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"reg.exe", {}, config) == WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"whoami.exe", {}, config) == WhitelistDecision::RejectExecutable);

    // Path-shape bypasses rejected.
    CHECK(CheckWhitelist(L".\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"\\\\server\\share\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"\\\\.\\Device\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\cmd.exe ", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32.\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);

    // System32evil sibling and System32 subdirectories rejected.
    CHECK(CheckWhitelist(L"C:\\Windows\\System32evil\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\sub\\cmd.exe", {L"/d", L"/s", L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectExecutable);

    // Non-whitelisted executables rejected (C06).
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\notepad.exe", {}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\powershell.exe", {}, config) ==
          WhitelistDecision::RejectExecutable);
    CHECK(CheckWhitelist(L"C:\\Users\\x\\evil.exe", {}, config) ==
          WhitelistDecision::RejectExecutable);

    // cmd.exe contract: /d /s /c required, /k rejected.
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\cmd.exe", {L"/c", L"dir"}, config) ==
          WhitelistDecision::RejectArgv);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\cmd.exe", {L"/d", L"/s", L"/k", L"dir"}, config) ==
          WhitelistDecision::RejectArgv);
    CHECK(CheckWhitelist(L"C:\\Windows\\System32\\cmd.exe", {L"/D", L"/S", L"/C", L"dir"}, config) ==
          WhitelistDecision::Allow);

    CHECK(CheckTrustedShellHost(
        L"C:\\Windows\\System32\\cmd.exe", {L"/d", L"/s", L"/c", L"echo ok"},
        L"echo ok", L"cmd", L"automatic", true, config) == TrustedShellDecision::Allow);
    CHECK(CheckTrustedShellHost(
        L"C:\\Windows\\System32\\cmd.exe", {L"/d", L"/s", L"/c", L"echo changed"},
        L"echo ok", L"cmd", L"automatic", true, config) == TrustedShellDecision::RejectArgv);
    CHECK(CheckTrustedShellHost(
        L"C:\\Tools\\bash.exe", {L"-c", L"echo ok"}, L"echo ok", L"bash",
        L"workspace_explicit", true, config) == TrustedShellDecision::Allow);
    CHECK(CheckTrustedShellHost(
        L"C:\\Tools\\bash.exe", {L"-c", L"echo ok"}, L"echo ok", L"bash",
        L"workspace_explicit", false, config) == TrustedShellDecision::RejectBinding);

    const std::wstring office = L"C:\\办公 包\\resources\\native\\office";
    CHECK(PackagedOfficeRoot(L"C:\\办公 包\\resources\\native\\runner\\spike02_helper.exe") == office);
    CHECK(PackagedOfficeRoot(L"C:\\办公 包\\resources\\native\\RUNNER\\spike02_helper.exe") == office);
    CHECK(PackagedOfficeRoot(L"C:\\办公 包\\resources\\native\\wrong\\spike02_helper.exe").empty());
    CHECK(PackagedOfficeRoot(L"C:\\spike02_helper.exe").empty());
    const std::wstring python = office + L"\\python\\python.exe";
    const std::wstring script = L"C:\\用户 目录\\Temp\\win7-agent-office-random\\a9-run.py";
    const std::wstring pythonPin = L"5275c42f7359fa2c7ec473be3240e57d5ce5b9301a26bd2e98e89bb9db074581";
    const std::vector<std::wstring> pythonArgs{L"-X", L"utf8", L"-B", script};
    CHECK(CheckPackagedOfficeHost(python, pythonArgs, script, L"python", office, pythonPin) == TrustedShellDecision::Allow);
    CHECK(CheckPackagedOfficeHost(python, pythonArgs, script, L"python", office, L"forged") == TrustedShellDecision::RejectBinding);
    CHECK(CheckPackagedOfficeHost(L"C:\\Other\\python.exe", pythonArgs, script, L"python", office, pythonPin) == TrustedShellDecision::RejectExecutable);
    CHECK(CheckPackagedOfficeHost(python, {L"-c", script}, script, L"python", office, pythonPin) == TrustedShellDecision::RejectArgv);
    for (const std::wstring& invalidScript : {
             L"C:\\work\\.\\a9-run.py", L"C:\\work\\..\\a9-run.py", L"C:\\work/a9-run.py",
             L"C:\\work\\\\a9-run.py", L"C:\\work:stream\\a9-run.py", L"C:\\work\\other.py"}) {
        CHECK(CheckPackagedOfficeHost(python, {L"-X", L"utf8", L"-B", invalidScript},
            invalidScript, L"python", office, pythonPin) == TrustedShellDecision::RejectArgv);
    }

    const std::wstring busybox = office + L"\\busybox\\busybox64.exe";
    const std::wstring busyboxPin = L"95343c871869cc0ab57ecec26b2f9af0370eb9c954f7e5ddd017163e4e0d09a0";
    CHECK(CheckPackagedOfficeHost(busybox, {L"ash", L"-c", L"echo ok && pwd"}, L"echo ok && pwd",
        L"busybox", office, busyboxPin) == TrustedShellDecision::Allow);
    CHECK(CheckPackagedOfficeHost(busybox, {L"sh", L"-c", L"echo ok && pwd"}, L"echo ok && pwd",
        L"busybox", office, busyboxPin) == TrustedShellDecision::RejectArgv);

    const std::wstring pdf = office + L"\\pdf\\a9_pdf_text.exe";
    const std::wstring pdfPin = L"c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5";
    const std::vector<std::wstring> pdfArgs{L"--text-v1"};
    CHECK(CheckPackagedOfficeHost(pdf, pdfArgs, L"--text-v1", L"pdf", office, pdfPin) == TrustedShellDecision::Allow);
    CHECK(CheckPackagedOfficeHost(pdf, {L"--text-v1", L"other.pdf"}, L"--text-v1", L"pdf", office, pdfPin) == TrustedShellDecision::RejectArgv);
    CHECK(CheckPackagedOfficeHost(pdf, pdfArgs, L"other.pdf", L"pdf", office, pdfPin) == TrustedShellDecision::RejectArgv);
    CHECK(CheckPackagedOfficeHost(pdf, pdfArgs, L"--text-v1", L"pdf", office, pythonPin) == TrustedShellDecision::RejectBinding);
    CHECK(CheckPackagedOfficeHost(pdf, pdfArgs, L"--text-v1", L"pdf", office,
        L"2cedac87c936c5790f53a474f13d3282ca1e6014858cff71d6a8b85faf23a3be") == TrustedShellDecision::RejectBinding);
    CHECK(CheckPackagedOfficeHost(python, pdfArgs, L"--text-v1", L"pdf", office, pdfPin) == TrustedShellDecision::RejectExecutable);
}

static void TestPathShape() {
    CHECK(ClassifyPathShape(L"C:\\Windows\\System32\\cmd.exe") == PathShape::Absolute);
    CHECK(ClassifyPathShape(L"c:/windows/system32/cmd.exe") == PathShape::Absolute);
    CHECK(ClassifyPathShape(L"cmd.exe") == PathShape::BareName);
    CHECK(ClassifyPathShape(L"C:cmd.exe") == PathShape::DriveRelative);
    CHECK(ClassifyPathShape(L"C:") == PathShape::DriveRelative);
    CHECK(ClassifyPathShape(L"\\\\server\\share\\cmd.exe") == PathShape::Unc);
    CHECK(ClassifyPathShape(L"\\\\.\\COM1") == PathShape::Device);
    CHECK(ClassifyPathShape(L"\\\\?\\C:\\x") == PathShape::Device);
    CHECK(ClassifyPathShape(L".\\cmd.exe") == PathShape::Relative);
    CHECK(ClassifyPathShape(L"..\\x.exe") == PathShape::Relative);
    CHECK(ClassifyPathShape(L"\\cmd.exe") == PathShape::Relative);
    CHECK(ClassifyPathShape(L"foo\\bar.exe") == PathShape::Relative);
    CHECK(ClassifyPathShape(L"C:\\Windows\\System32\\cmd.exe ") == PathShape::TrailingDotOrSpace);
    CHECK(ClassifyPathShape(L"C:\\Windows\\System32.\\cmd.exe") == PathShape::TrailingDotOrSpace);
    CHECK(ClassifyPathShape(std::wstring(L"C:\\a\0b", 5)) == PathShape::EmbeddedNul);
}

static void TestAclPolicy() {
    // Boundary-safe containment.
    CHECK(PathWithinRoot(L"C:\\acc\\A1\\generated", L"C:\\acc"));
    CHECK(PathWithinRoot(L"C:\\acc\\A1\\generated\\c03", L"C:\\acc\\A1\\generated"));
    CHECK(PathWithinRoot(L"C:\\acc\\A1\\generated", L"C:\\acc\\A1\\generated"));
    CHECK(!PathWithinRoot(L"C:\\acc2\\x", L"C:\\acc"));
    CHECK(!PathWithinRoot(L"C:\\acc\\A1\\generatedevil", L"C:\\acc\\A1\\generated"));

    CHECK(IsUnderSystem32(L"C:\\Windows\\System32\\cmd.exe", L"C:\\Windows\\System32"));
    CHECK(!IsUnderSystem32(L"C:\\Windows\\System32", L"C:\\Windows\\System32"));
    CHECK(!IsUnderSystem32(L"C:\\Windows\\System32evil\\cmd.exe", L"C:\\Windows\\System32"));

    // ValidateAclPolicy: valid policy passes; escapes are refused.
    ProcessConfig ok;
    ok.aclPolicy.valid = true;
    ok.aclPolicy.acceptanceRoot = L"C:\\acc";
    ok.aclPolicy.perRunRoot = L"C:\\acc\\A1\\generated";
    ok.allowedDirectories = {L"C:\\acc\\A1\\generated\\c03"};
    ok.protectedDirectories = {L"C:\\acc\\A1\\generated\\protected-outside"};
    std::wstring error;
    CHECK(ValidateAclPolicy(ok, &error));

    ProcessConfig none;  // no ACL request -> valid without a policy
    CHECK(ValidateAclPolicy(none, &error));

    ProcessConfig noPolicy;  // ACL request without policy -> refused
    noPolicy.allowedDirectories = {L"C:\\x"};
    CHECK(!ValidateAclPolicy(noPolicy, &error));

    ProcessConfig badRoot;  // perRunRoot outside acceptanceRoot -> refused
    badRoot.aclPolicy.valid = true;
    badRoot.aclPolicy.acceptanceRoot = L"C:\\acc";
    badRoot.aclPolicy.perRunRoot = L"C:\\elsewhere";
    badRoot.allowedDirectories = {L"C:\\elsewhere\\c03"};
    CHECK(!ValidateAclPolicy(badRoot, &error));

    ProcessConfig badTarget;  // target outside perRunRoot -> refused
    badTarget.aclPolicy.valid = true;
    badTarget.aclPolicy.acceptanceRoot = L"C:\\acc";
    badTarget.aclPolicy.perRunRoot = L"C:\\acc\\A1\\generated";
    badTarget.protectedDirectories = {L"C:\\Windows"};
    CHECK(!ValidateAclPolicy(badTarget, &error));

    ProcessConfig sibling;  // sibling-prefix target -> refused
    sibling.aclPolicy.valid = true;
    sibling.aclPolicy.acceptanceRoot = L"C:\\acc";
    sibling.aclPolicy.perRunRoot = L"C:\\acc\\A1\\generated";
    sibling.allowedDirectories = {L"C:\\acc\\A1\\generatedevil"};
    CHECK(!ValidateAclPolicy(sibling, &error));
}

static void TestRenderResult() {
    ProcessResult result;
    result.exitCode = 0;
    result.executionTimeMs = 16;
    result.containmentVerified = true;
    result.inputDetached = true;
    result.childJobAssignmentVerified = true;
    result.tokenAudit.verified = true;
    result.tokenAudit.isRestricted = true;
    result.tokenAudit.isPrimary = true;
    result.tokenAudit.restrictedSidSetVerified = true;
    result.tokenAudit.userRestrictedSid = true;
    result.tokenAudit.worldRestrictedSid = true;
    result.tokenAudit.administratorsRestrictedSid = false;
    result.tokenAudit.restrictedSidCount = 8;
    result.tokenAudit.integritySid = L"S-1-16-4096";
    result.tokenAudit.integrityRid = 4096;
    const std::string text = "hello 中文\n";
    result.stdoutBytes.assign(text.begin(), text.end());
    AclChangeRecord record;
    record.path = L"C:\\外部";
    record.mechanism = L"deny_ace";
    record.applied = true;
    record.verified = true;
    record.rolledBack = true;
    result.aclChanges.push_back(record);

    const std::string json = RenderResultJson("c03-boundary", result);
    CHECK(json.find("\"status\":\"completed\"") != std::string::npos);
    CHECK(json.find("\"exitCode\":0") != std::string::npos);
    CHECK(json.find("\"containmentVerified\":true") != std::string::npos);
    CHECK(json.find("\"inputDetached\":true") != std::string::npos);
    CHECK(json.find("\"hostJob\":{\"detected\":false,\"breakaway\":\"none\"") != std::string::npos);
    CHECK(json.find("\"childJobAssignmentVerified\":true") != std::string::npos);
    CHECK(json.find("\"source\":\"suspended_child_process_token\"") != std::string::npos);
    CHECK(json.find("\"verified\":true") != std::string::npos);
    CHECK(json.find("\"isRestricted\":true") != std::string::npos);
    CHECK(json.find("\"tokenType\":\"primary\"") != std::string::npos);
    CHECK(json.find("\"restrictedSidSetVerified\":true") != std::string::npos);
    CHECK(json.find("\"userRestrictedSid\":true") != std::string::npos);
    CHECK(json.find("\"worldRestrictedSid\":true") != std::string::npos);
    CHECK(json.find("\"administratorsRestrictedSid\":false") != std::string::npos);
    CHECK(json.find("\"restrictedSidCount\":8") != std::string::npos);
    CHECK(json.find("\"integritySid\":\"S-1-16-4096\"") != std::string::npos);
    CHECK(json.find("\"integrityRid\":4096") != std::string::npos);
    CHECK(json.find("\"stdoutSize\":13") != std::string::npos);
    // "hello 中文\n" = 68 65 6c 6c 6f 20 e4 b8 ad e6 96 87 0a (13 bytes)
    CHECK(json.find("\"stdoutBase64\":\"aGVsbG8g5Lit5paHCg==\"") != std::string::npos);
    CHECK(json.find("\"mechanism\":\"deny_ace\"") != std::string::npos);
    CHECK(json.find("\"rolledBack\":true") != std::string::npos);
    // Response is single-line JSON.
    CHECK(json.find('\n') == std::string::npos);

    // Truncation flag.
    ProcessResult truncated;
    truncated.exitCode = 1;
    truncated.timedOut = true;
    truncated.outputTruncated = true;
    const std::string json2 = RenderResultJson("r", truncated);
    CHECK(json2.find("\"timedOut\":true") != std::string::npos);
    CHECK(json2.find("\"outputTruncated\":true") != std::string::npos);

    // Error rendering keeps the C02 contract (error field at top level).
    const std::string err = RenderErrorJson("c02", "HOST_ALREADY_IN_JOB", "host in job");
    CHECK(err.find("\"error\":\"HOST_ALREADY_IN_JOB\"") != std::string::npos);
    CHECK(err.find("\"type\":\"error\"") != std::string::npos);

    ProcessResult currentUser;
    currentUser.schemaVersion = 2;
    currentUser.profileId = L"a9-trusted-shell-current-user-v1";
    currentUser.childPid = 42;
    currentUser.containmentVerified = true;
    currentUser.childJobAssignmentVerified = true;
    currentUser.inputDetached = true;
    currentUser.stdoutCaptureReady = true;
    currentUser.stderrCaptureReady = true;
    currentUser.cleanupConfirmed = true;
    currentUser.workDirAclModified = false;
    currentUser.tokenAudit.verified = true;
    currentUser.tokenAudit.isPrimary = true;
    currentUser.tokenAudit.isRestricted = false;
    currentUser.tokenAudit.sameUser = true;
    currentUser.tokenAudit.lowIntegrity = false;
    currentUser.tokenAudit.integritySid = L"S-1-16-8192";
    currentUser.tokenAudit.integrityRid = 8192;
    const std::string started = RenderStartedJson("v2", currentUser);
    CHECK(started.find("\"schemaVersion\":2") != std::string::npos);
    CHECK(started.find("\"type\":\"execution_started\"") != std::string::npos);
    CHECK(started.find("\"childPid\":42") != std::string::npos);
    CHECK(started.find("\"restrictedToken\":false") != std::string::npos);
    CHECK(started.find("\"lowIntegrity\":false") != std::string::npos);
    const std::string currentResult = RenderResultJson("v2", currentUser);
    CHECK(currentResult.find("\"schemaVersion\":2") != std::string::npos);
    CHECK(currentResult.find("\"cleanupConfirmed\":true") != std::string::npos);
    CHECK(currentResult.find("\"workDirAclModified\":false") != std::string::npos);
    CHECK(currentResult.find("aclChanges") == std::string::npos);
    const std::string v2Error = RenderErrorJson("v2", "FAILED", "safe", 2);
    CHECK(v2Error.find("\"schemaVersion\":2") != std::string::npos);
}

static void TestOutputFramePlanning() {
    ProcessResult result;
    result.schemaVersion = 3;
    result.profileId = L"a9-trusted-shell-current-user-v2";

    // Full frame stays within the frozen 16 KiB output_chunk protocol bound.
    const OutputFramePlan first = PlanOutputFrame(result, true, 1024 * 1024, 40000);
    CHECK(first.payloadBytes == kMaxOutputFrameBytes);
    CHECK(!first.emitTruncationNotice);
    OutputSequenceTicket ticket = AllocateOutputSequence(result, true);
    CHECK(ticket.seq == 1 && ticket.offset == 0);
    CommitOutputSequence(&result, true, ticket, first.payloadBytes);
    CHECK(result.lastOutputSeq == 1);
    CHECK(result.stdoutRaw == 16384 && result.stdoutEmitted == 16384 && result.stdoutChunks == 1);

    // Byte cap crossing emits the partial payload, then reports byte_limit.
    ProcessResult capped;
    const OutputFramePlan partial = PlanOutputFrame(capped, false, 10000, 65536);
    CHECK(partial.payloadBytes == 10000);
    CHECK(partial.emitTruncationNotice);
    CHECK(std::string(partial.truncationReason) == "byte_limit");

    // Chunk/event limit: a full 4096th frame is still allowed; the next block truncates.
    ProcessResult eventLimited;
    eventLimited.stderrChunks = 4095;
    eventLimited.stderrEmitted = 5000;
    eventLimited.stderrRaw = 5000;
    const OutputFramePlan lastSlot = PlanOutputFrame(eventLimited, false, 1024 * 1024, 16384);
    CHECK(lastSlot.payloadBytes == 16384);
    CHECK(!lastSlot.emitTruncationNotice);
    CommitOutputSequence(&eventLimited, false, AllocateOutputSequence(eventLimited, false),
                         lastSlot.payloadBytes);
    CHECK(eventLimited.stderrChunks == 4096);
    const OutputFramePlan exhausted = PlanOutputFrame(eventLimited, false, 1024 * 1024, 65536);
    CHECK(exhausted.payloadBytes == 0);
    CHECK(exhausted.emitTruncationNotice);
    CHECK(std::string(exhausted.truncationReason) == "event_limit");

    // Cap reached exactly -> byte_limit with no payload.
    ProcessResult atCap;
    atCap.stdoutEmitted = 1024;
    atCap.stdoutRaw = 1024;
    const OutputFramePlan zeroPlan = PlanOutputFrame(atCap, true, 1024, 100);
    CHECK(zeroPlan.payloadBytes == 0);
    CHECK(zeroPlan.emitTruncationNotice);
    CHECK(std::string(zeroPlan.truncationReason) == "byte_limit");

    // Partial payload that also fills chunk slot 4096 uses event_limit (existing contract).
    ProcessResult bothLimited;
    bothLimited.stdoutChunks = 4095;
    const OutputFramePlan bothPlan = PlanOutputFrame(bothLimited, true, 5000, 30000);
    CHECK(bothPlan.payloadBytes == 5000);
    CHECK(bothPlan.emitTruncationNotice);
    CHECK(std::string(bothPlan.truncationReason) == "event_limit");
}

static void TestOutputSequenceConcurrencyAndRejection() {
    // Enqueue rejection must not advance seq/offset/raw/emitted/chunks.
    ProcessResult rejected;
    rejected.schemaVersion = 3;
    const OutputSequenceTicket firstTry = AllocateOutputSequence(rejected, true);
    CHECK(firstTry.seq == 1 && firstTry.offset == 0);
    // Simulated Enqueue failure: caller never calls CommitOutputSequence.
    CHECK(rejected.lastOutputSeq == 0 && rejected.stdoutRaw == 0 &&
          rejected.stdoutEmitted == 0 && rejected.stdoutChunks == 0);
    const OutputSequenceTicket retry = AllocateOutputSequence(rejected, true);
    CHECK(retry.seq == 1 && retry.offset == 0);
    CommitOutputSequence(&rejected, true, retry, 42);
    CHECK(rejected.lastOutputSeq == 1 && rejected.stdoutRaw == 42 &&
          rejected.stdoutEmitted == 42 && rejected.stdoutChunks == 1);
    const OutputSequenceTicket dropped = AllocateOutputSequence(rejected, true);
    CHECK(dropped.seq == 2 && dropped.offset == 42);
    // Simulated cancel/timeout rejection of this frame: still unchanged.
    CHECK(rejected.lastOutputSeq == 1 && rejected.stdoutRaw == 42 &&
          rejected.stdoutEmitted == 42 && rejected.stdoutChunks == 1);

    // Two reader-like threads encode outside the lock, serialize seq allocation
    // + enqueue + commit under the shared lock, and must produce 1..N with no gaps.
    ProcessResult shared;
    shared.schemaVersion = 3;
    std::mutex lock;
    std::vector<std::string> frames;
    std::atomic<int> remaining(2);
    auto reader = [&](bool isStdout, int count) {
        const char streamName[] = "stdout";
        for (int i = 0; i < count; ++i) {
            const unsigned char payload[37] = {'a'};
            const std::string encoded = Base64EncodeOutput(payload, sizeof(payload));
            std::this_thread::yield();  // widen the lock-free encode window
            std::lock_guard<std::mutex> guard(lock);
            const OutputSequenceTicket ticket = AllocateOutputSequence(shared, isStdout);
            const std::string frame = RenderOutputJsonWithBase64(
                "concurrent", isStdout ? streamName : "stderr", ticket.seq,
                ticket.offset, sizeof(payload), encoded);
            frames.push_back(frame);
            CommitOutputSequence(&shared, isStdout, ticket, sizeof(payload));
        }
        --remaining;
    };
    std::thread outThread(reader, true, 200);
    std::thread errThread(reader, false, 200);
    outThread.join();
    errThread.join();
    CHECK(remaining.load() == 0);
    CHECK(shared.lastOutputSeq == 400);
    CHECK(static_cast<long long>(frames.size()) == 400);
    CHECK(shared.stdoutRaw == 200LL * 37 && shared.stdoutEmitted == 200LL * 37 &&
          shared.stdoutChunks == 200);
    CHECK(shared.stderrRaw == 200LL * 37 && shared.stderrEmitted == 200LL * 37 &&
          shared.stderrChunks == 200);
    std::vector<long long> seqs;
    for (const std::string& frame : frames) {
        const size_t pos = frame.find("\"seq\":");
        CHECK(pos != std::string::npos);
        if (pos == std::string::npos) continue;
        size_t end = pos + 6;
        while (end < frame.size() && frame[end] >= '0' && frame[end] <= '9') ++end;
        seqs.push_back(std::stoll(frame.substr(pos + 6, end - (pos + 6))));
    }
    std::sort(seqs.begin(), seqs.end());
    CHECK(seqs.size() == 400);
    for (size_t i = 0; i < seqs.size(); ++i) {
        CHECK(seqs[i] == static_cast<long long>(i + 1));
    }
}

struct HostBackpressureQueue {
    std::mutex mutex;
    std::condition_variable cv;
    size_t bytes = 0;
    bool failed = false;
    bool closing = false;
    std::atomic<bool> stop{false};
    int waiters = 0;
};

static StreamWriterAdmitDecision HostTryEnqueue(HostBackpressureQueue* queue,
                                                size_t entryBytes,
                                                unsigned long long waitLimitMs) {
    const auto start = std::chrono::steady_clock::now();
    std::unique_lock<std::mutex> guard(queue->mutex);
    for (;;) {
        const auto elapsed = static_cast<unsigned long long>(
            std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - start).count());
        const StreamWriterAdmitDecision decision = DecideStreamWriterAdmit(
            queue->failed, queue->closing, queue->stop.load(), queue->bytes,
            entryBytes, elapsed, waitLimitMs);
        if (decision == StreamWriterAdmitDecision::kEnqueue) {
            queue->bytes += entryBytes;
            return decision;
        }
        if (decision != StreamWriterAdmitDecision::kWait) return decision;
        queue->waiters++;
        queue->cv.notify_all();
        queue->cv.wait_for(guard, std::chrono::milliseconds(5));
        queue->waiters--;
    }
}

static void TestBackpressureQueueWaitAndCancelWake() {
    CHECK(kStreamWriterMaxFrameBytes == 32768);
    CHECK(kStreamWriterMaxQueueBytes == 256 * 1024);
    CHECK(DecideStreamWriterAdmit(false, false, false, 256 * 1024 - 100, 101,
                                  0, 5000) == StreamWriterAdmitDecision::kWait);
    CHECK(DecideStreamWriterAdmit(false, false, true, 0, 10, 0, 5000) ==
          StreamWriterAdmitDecision::kStop);
    CHECK(DecideStreamWriterAdmit(false, false, false, 256 * 1024, 10, 5000, 5000) ==
          StreamWriterAdmitDecision::kTimeout);
    CHECK(DecideStreamWriterAdmit(true, false, false, 0, 10, 0, 5000) ==
          StreamWriterAdmitDecision::kRejected);
    CHECK(DecideStreamWriterAdmit(false, true, false, 0, 10, 0, 5000) ==
          StreamWriterAdmitDecision::kRejected);

    const size_t entryBytes = kStreamWriterMaxFrameBytes + 1;  // includes trailing '\n'
    const size_t sevenEntries = entryBytes * 7;
    CHECK(sevenEntries + entryBytes > kStreamWriterMaxQueueBytes);

    // Full 256 KiB queue waits, then wakes when the writer frees space.
    {
        HostBackpressureQueue queue;
        queue.bytes = sevenEntries;
        std::atomic<int> decision{99};
        auto producer = std::thread([&]() {
            decision.store(static_cast<int>(HostTryEnqueue(&queue, entryBytes, 2000)));
        });
        {
            std::unique_lock<std::mutex> guard(queue.mutex);
            queue.cv.wait_for(guard, std::chrono::milliseconds(1000),
                              [&]() { return queue.waiters > 0; });
            CHECK(queue.waiters == 1);
            CHECK(queue.bytes == sevenEntries);
            queue.bytes -= entryBytes;
            queue.cv.notify_all();
        }
        producer.join();
        CHECK(decision.load() == static_cast<int>(StreamWriterAdmitDecision::kEnqueue));
        CHECK(queue.bytes == sevenEntries);
    }

    // Stop/cancel signal wakes a blocked enqueue promptly without consuming capacity.
    {
        HostBackpressureQueue queue;
        queue.bytes = sevenEntries;
        std::atomic<int> decision{99};
        auto producer = std::thread([&]() {
            decision.store(static_cast<int>(HostTryEnqueue(&queue, entryBytes, 5000)));
        });
        {
            std::unique_lock<std::mutex> guard(queue.mutex);
            queue.cv.wait_for(guard, std::chrono::milliseconds(1000),
                              [&]() { return queue.waiters > 0; });
            CHECK(queue.waiters == 1);
            queue.stop.store(true);
            queue.cv.notify_all();
        }
        producer.join();
        CHECK(decision.load() == static_cast<int>(StreamWriterAdmitDecision::kStop));
        CHECK(queue.bytes == sevenEntries);
    }

    // Bounded wait times out cleanly if no space or cancel arrives.
    {
        HostBackpressureQueue queue;
        queue.bytes = sevenEntries;
        const auto started = std::chrono::steady_clock::now();
        const StreamWriterAdmitDecision decision =
            HostTryEnqueue(&queue, entryBytes, 40);
        const long long elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - started).count();
        CHECK(decision == StreamWriterAdmitDecision::kTimeout);
        CHECK(elapsed >= 30);
        CHECK(queue.bytes == sevenEntries);
    }
}

static void TestTruncationDiscardJoinMerge() {
    ProcessResult result;
    result.schemaVersion = 3;
    const std::string requestId = "trunc";
    const long long cap = 20000;
    const size_t blockSize = 65536;
    std::vector<unsigned char> block(blockSize, 0x5A);
    std::vector<std::string> frames;
    long long privateRaw = 0;
    size_t offset = 0;
    while (offset < blockSize && !result.stderrTruncated) {
        const OutputFramePlan plan = PlanOutputFrame(result, false, cap, blockSize - offset);
        if (plan.emitTruncationNotice && plan.payloadBytes == 0) {
            frames.push_back(RenderTruncatedJson(requestId, "stderr", plan.truncationReason));
            MarkOutputStreamTruncated(&result, false);
            privateRaw += static_cast<long long>(blockSize - offset);
            break;
        }
        const std::string encoded = Base64EncodeOutput(block.data() + offset, plan.payloadBytes);
        const OutputSequenceTicket ticket = AllocateOutputSequence(result, false);
        frames.push_back(RenderOutputJsonWithBase64(requestId, "stderr", ticket.seq,
                                                   ticket.offset, plan.payloadBytes, encoded));
        CommitOutputSequence(&result, false, ticket, plan.payloadBytes);
        offset += plan.payloadBytes;
        if (plan.emitTruncationNotice) {
            frames.push_back(RenderTruncatedJson(requestId, "stderr", plan.truncationReason));
            MarkOutputStreamTruncated(&result, false);
            privateRaw += static_cast<long long>(blockSize - offset);
        }
    }
    // Subsequent lock-free discard reads: two more 64 KiB blocks.
    privateRaw += static_cast<long long>(blockSize * 2);
    MergeReaderPrivateRaw(&result, false, privateRaw);

    const long long emitted = result.stderrEmitted;
    const long long raw = result.stderrRaw;
    const long long omitted = raw - emitted;
    CHECK(emitted == 20000);
    CHECK(raw == 196608);
    CHECK(omitted == 176608);
    CHECK(raw == emitted + omitted);
    CHECK(result.stderrTruncated && result.outputTruncated);
    CHECK(result.lastOutputSeq == 2);
    CHECK(result.stderrChunks == 2);
    CHECK(frames.size() == 3);
    CHECK(frames[0].find("\"byteLength\":16384") != std::string::npos);
    CHECK(frames[1].find("\"byteLength\":3616") != std::string::npos);
    CHECK(frames[2].find("\"reason\":\"byte_limit\"") != std::string::npos);
    const std::string rendered = RenderResultJson(requestId, result);
    CHECK(rendered.find("\"rawBytesRead\":196608") != std::string::npos);
    CHECK(rendered.find("\"emittedBytes\":20000") != std::string::npos);
    CHECK(rendered.find("\"omittedBytes\":176608") != std::string::npos);
    CHECK(rendered.find("\"outputTruncated\":true") != std::string::npos);

    // A canceled/dropped truncation notice must not mark truncation or add omitted bytes.
    ProcessResult canceled;
    canceled.schemaVersion = 3;
    const OutputFramePlan canceledPlan = PlanOutputFrame(canceled, true, 10000, 65536);
    CHECK(canceledPlan.payloadBytes == 10000 && canceledPlan.emitTruncationNotice);
    const OutputSequenceTicket canceledTicket = AllocateOutputSequence(canceled, true);
    CommitOutputSequence(&canceled, true, canceledTicket, canceledPlan.payloadBytes);
    // Truncation notice enqueue fails/stopped: no MarkOutputStreamTruncated, no privateRaw merge.
    CHECK(canceled.stdoutRaw == 10000 && canceled.stdoutEmitted == 10000);
    CHECK(!canceled.stdoutTruncated && !canceled.outputTruncated);
    CHECK(canceled.lastOutputSeq == 1 && canceled.stdoutChunks == 1);
}

int main() {
    TestOutputFramePlanning();
    TestOutputSequenceConcurrencyAndRejection();
    TestBackpressureQueueWaitAndCancelWake();
    TestTruncationDiscardJoinMerge();
    std::wstring releaseId; std::string releaseError;
    CHECK(ParseReleaseControl(R"({"schemaVersion":3,"type":"release","requestId":"r","releaseId":"release_1"})", L"r", &releaseId, &releaseError));
    CHECK(releaseId == L"release_1");
    CHECK(!ParseReleaseControl(R"({"schemaVersion":3,"type":"release","requestId":"wrong","releaseId":"release_1"})", L"r", &releaseId, &releaseError));
    CHECK(!ParseReleaseControl(R"({"schemaVersion":2,"type":"release","requestId":"r","releaseId":"release_1"})", L"r", &releaseId, &releaseError));
    CHECK(!ParseReleaseControl(R"({"schemaVersion":3,"type":"release","requestId":"r","releaseId":"release_1","pid":42})", L"r", &releaseId, &releaseError));
    CHECK(!ParseReleaseControl(R"({"schemaVersion":3,"type":"release","requestId":"r","releaseId":"release_1","releaseId":"release_2"})", L"r", &releaseId, &releaseError));
    ProcessResult released; released.schemaVersion = 3; released.profileId = L"a9-trusted-shell-current-user-v2";
    CHECK(RenderReleasedJson("r", released).empty());
    released.childPid = 42; released.releaseId = L"release_1"; released.ownershipReleased = true;
    const std::string receipt = RenderReleasedJson("r", released);
    CHECK(receipt.find("execution_released") != std::string::npos);
    CHECK(receipt.find("jobKillOnCloseDisabled\":true") != std::string::npos);

    TestTokenGroupsSizeProbe();
    TestHostJobLaunchPolicy();
    TestJsonParser();
    TestParseJsonConfig();
    TestCancelControl();
    TestArgvBuilder();
    TestPathShape();
    TestWhitelist();
    TestAclPolicy();
    TestRenderResult();
    ProcessResult streaming; streaming.schemaVersion = 3; streaming.profileId = L"a9-trusted-shell-current-user-v2";
    streaming.lastOutputSeq = 2; streaming.stdoutRaw = 7; streaming.stdoutEmitted = 5; streaming.outputTruncated = true;
    const std::string streamResult = RenderResultJson("v3", streaming);
    CHECK(streamResult.find("\"lastOutputSeq\":2") != std::string::npos);
    CHECK(streamResult.find("\"omittedBytes\":2") != std::string::npos);
    CHECK(streamResult.find("stdoutBase64") == std::string::npos);
    JsonValue streamedJson; std::string streamedError;
    CHECK(JsonParse(streamResult, &streamedJson, &streamedError));
    CHECK(JsonAsInt(*JsonObjectGet(streamedJson, L"schemaVersion"), -1) == 3);
    CHECK(JsonAsInt(*JsonObjectGet(*JsonObjectGet(streamedJson, L"stdout"), L"rawBytesRead"), -1) == 7);
    const unsigned char tick[] = {116, 105, 99, 107};
    CHECK(RenderOutputJson("v3", "stdout", 1, 0, tick, 4).find("\"dataBase64\":\"dGljaw==\"") != std::string::npos);
    CHECK(RenderTruncatedJson("v3", "stderr", "byte_limit").find("output_truncated") != std::string::npos);

    if (gFailures == 0) {
        std::printf("logic_tests: ALL PASS\n");
        return 0;
    }
    std::fprintf(stderr, "logic_tests: %d failure(s)\n", gFailures);
    return 1;
}
