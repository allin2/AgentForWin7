#include "stream_writer.h"
#ifdef _WIN32
namespace spike02 {
StreamWriter::StreamWriter() {
  InitializeCriticalSection(&lock_);
  InitializeConditionVariable(&space_cv_);
  wake_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (wake_) thread_ = CreateThread(nullptr, 0, Run, this, 0, nullptr);
  if (!thread_) failed_ = true;
}
StreamWriter::~StreamWriter() {
  Finish();
  if (thread_) CloseHandle(thread_);
  if (wake_) CloseHandle(wake_);
  while (head_) { Node* n = head_; head_ = n->next; HeapFree(GetProcessHeap(), 0, n); }
  DeleteCriticalSection(&lock_);
}
StreamWriter::EnqueueResult StreamWriter::Enqueue(const std::string& frame,
                                                  const std::atomic<bool>* stopFlag) {
  if (frame.size() > kStreamWriterMaxFrameBytes) return EnqueueResult::kRejected;
  const size_t size = frame.size() + 1;
  const ULONGLONG start = GetTickCount64();
  EnterCriticalSection(&lock_);
  for (;;) {
    const bool stopRequested = stopFlag != nullptr &&
        stopFlag->load(std::memory_order_acquire);
    const ULONGLONG elapsed = GetTickCount64() - start;
    const StreamWriterAdmitDecision decision = DecideStreamWriterAdmit(
        failed_, closing_, stopRequested, bytes_, size, elapsed,
        kStreamWriterBackpressureWaitMs);
    if (decision == StreamWriterAdmitDecision::kStop) {
      LeaveCriticalSection(&lock_);
      return EnqueueResult::kStopped;
    }
    if (decision == StreamWriterAdmitDecision::kRejected ||
        decision == StreamWriterAdmitDecision::kTimeout) {
      LeaveCriticalSection(&lock_);
      return EnqueueResult::kRejected;
    }
    if (decision == StreamWriterAdmitDecision::kEnqueue) break;
    const DWORD remaining = static_cast<DWORD>(
        kStreamWriterBackpressureWaitMs - elapsed > 0x7FFFFFFFULL
            ? 0x7FFFFFFFULL
            : kStreamWriterBackpressureWaitMs - elapsed);
    if (!SleepConditionVariableCS(&space_cv_, &lock_, remaining) &&
        GetLastError() != ERROR_TIMEOUT) {
      LeaveCriticalSection(&lock_);
      return EnqueueResult::kRejected;
    }
  }
  Node* node = static_cast<Node*>(HeapAlloc(GetProcessHeap(), 0, sizeof(Node) + size));
  if (!node) {
    failed_ = true;
    WakeAllConditionVariable(&space_cv_);
    LeaveCriticalSection(&lock_);
    return EnqueueResult::kRejected;
  }
  node->next = nullptr; node->size = static_cast<DWORD>(size);
  CopyMemory(node->data, frame.data(), frame.size()); node->data[frame.size()] = '\n';
  if (tail_) tail_->next = node; else head_ = node;
  tail_ = node; bytes_ += size;
  LeaveCriticalSection(&lock_); SetEvent(wake_); return EnqueueResult::kEnqueued;
}
bool StreamWriter::Failed() {
  EnterCriticalSection(&lock_); const bool failed = failed_; LeaveCriticalSection(&lock_); return failed;
}
void StreamWriter::WakeWaiters() {
  // Take the lock so a wake cannot land between a waiter's stop check and its
  // atomic SleepConditionVariableCS release.
  EnterCriticalSection(&lock_);
  WakeAllConditionVariable(&space_cv_);
  LeaveCriticalSection(&lock_);
}
DWORD WINAPI StreamWriter::Run(void* context) {
  StreamWriter* w = static_cast<StreamWriter*>(context);
  for (;;) {
    EnterCriticalSection(&w->lock_);
    Node* n = w->head_;
    const bool closed = w->closing_;
    if (n) { w->head_ = n->next; if (!w->head_) w->tail_ = nullptr; }
    LeaveCriticalSection(&w->lock_);
    if (!n) {
      if (closed) return 0;
      if (WaitForSingleObject(w->wake_, INFINITE) != WAIT_OBJECT_0) {
        EnterCriticalSection(&w->lock_); w->failed_ = true;
        WakeAllConditionVariable(&w->space_cv_); LeaveCriticalSection(&w->lock_);
        return 1;
      }
      continue;
    }
    DWORD written = 0; DWORD total = 0; bool ok = true;
    while (total < n->size) {
      if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), n->data + total, n->size - total, &written, nullptr) || written == 0) { ok = false; break; }
      total += written;
    }
    EnterCriticalSection(&w->lock_); w->bytes_ -= n->size; if (!ok) w->failed_ = true;
    WakeAllConditionVariable(&w->space_cv_); LeaveCriticalSection(&w->lock_);
    HeapFree(GetProcessHeap(), 0, n);
    if (!ok) return 1;
  }
}
bool StreamWriter::Finish() {
  if (!thread_) return false;
  EnterCriticalSection(&lock_); closing_ = true;
  WakeAllConditionVariable(&space_cv_); LeaveCriticalSection(&lock_);
  SetEvent(wake_);
  if (WaitForSingleObject(thread_, 5000) != WAIT_OBJECT_0) {
    CancelSynchronousIo(thread_);
    if (WaitForSingleObject(thread_, 5000) != WAIT_OBJECT_0) {
      // Fail closed: no stack/queue destruction while a writer still accesses it.
      ExitProcess(10);
    }
    return false;
  }
  return !Failed();
}
}
#endif
