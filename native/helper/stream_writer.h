#ifndef A9_STREAM_WRITER_H
#define A9_STREAM_WRITER_H
#include <cstddef>
#include <string>
namespace spike02 {
constexpr size_t kStreamWriterMaxFrameBytes = 32768;
constexpr size_t kStreamWriterMaxQueueBytes = 256 * 1024;
constexpr unsigned long long kStreamWriterBackpressureWaitMs = 5000;

enum class StreamWriterAdmitDecision {
  kEnqueue,
  kWait,
  kStop,
  kRejected,
  kTimeout,
};

inline StreamWriterAdmitDecision DecideStreamWriterAdmit(
    bool failed, bool closing, bool stopRequested, size_t queuedBytes,
    size_t queueEntryBytes, unsigned long long waitedMs,
    unsigned long long waitLimitMs) {
  if (failed || closing) return StreamWriterAdmitDecision::kRejected;
  if (stopRequested) return StreamWriterAdmitDecision::kStop;
  if (queuedBytes + queueEntryBytes <= kStreamWriterMaxQueueBytes) {
    return StreamWriterAdmitDecision::kEnqueue;
  }
  if (waitedMs >= waitLimitMs) return StreamWriterAdmitDecision::kTimeout;
  return StreamWriterAdmitDecision::kWait;
}
}
#ifdef _WIN32
#include <atomic>
#include <windows.h>
namespace spike02 {
// The worker uses Win32 exclusively; queue allocation happens through the process heap.
class StreamWriter {
 public:
  enum class EnqueueResult { kEnqueued, kStopped, kRejected };
  StreamWriter();
  ~StreamWriter();
  EnqueueResult Enqueue(const std::string& frame, const std::atomic<bool>* stopFlag = nullptr);
  bool Failed();
  bool Finish();
  void WakeWaiters();
 private:
  struct Node { Node* next; DWORD size; char data[1]; };
  static DWORD WINAPI Run(void* context);
  CRITICAL_SECTION lock_;
  CONDITION_VARIABLE space_cv_;
  HANDLE wake_ = nullptr;
  HANDLE thread_ = nullptr;
  Node* head_ = nullptr;
  Node* tail_ = nullptr;
  size_t bytes_ = 0;
  bool closing_ = false;
  bool failed_ = false;
};
}
#endif
#endif
