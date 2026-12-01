/* 自包含示例 🧩：用于验证 UTF-16 光标到 UTF-8 字节位置的转换。
 * 在函数中右击变量、typedef 或成员，选择 View Struct Map。
 */
struct device { int state; };
struct pci_dev { struct device dev; struct pci_dev *next; };
typedef struct pci_dev pci_dev_t;
typedef pci_dev_t **pci_dev_handle_t;

/* This tag deliberately shares the variable's name. */
struct pdev { int different_type; };
struct count { int different_type; };

static void inspect_device(pci_dev_t *pdev, pci_dev_handle_t handle)
{
    pci_dev_t local = *pdev;
    pci_dev_t *alias = pdev;
    pci_dev_t entries[2] = {0};
    struct local_record { long count; } scoped;
    struct { int value; } anonymous;
    typedef struct { int value; } local_item_t;
    local_item_t named_local;
    int count = 0;

    (void)pdev;
    (void)pdev->dev;
    (void)local.dev;
    (void)handle;
    (void)entries[0];
    (void)alias->next;
    (void)pdev->dev.state;
    (void)scoped;
    (void)anonymous;
    (void)named_local;
    (void)count;
    {
        struct device *pdev = &local.dev;
        (void)pdev;
    }
}
