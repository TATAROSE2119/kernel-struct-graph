/* Self-contained kernel-style patterns; not Linux kernel declarations. */
#define container_of(ptr, type, member) ((type *)((char *)(ptr) - __builtin_offsetof(type, member)))
#define list_entry(ptr, type, member) container_of(ptr, type, member)
struct list_head { struct list_head *next, *prev; };
struct work_item { int pending; };
struct device { int state; };
struct operations { int (*probe)(struct device *); };
struct driver { struct list_head node; struct work_item work; struct operations ops;
                int count; int *pointer; int values[4]; };

static int sample_probe(struct device *dev) { return dev->state; }
struct operations registered_ops = { .probe = sample_probe };
static void set_value(int *value) { *value = 9; }
static void forward_value(int *value) { set_value(value); }

void update_driver(struct driver *driver, struct list_head *node,
                   struct work_item *work, struct device *dev)
{
    struct driver *owner = container_of(work, struct driver, work);
    struct driver *entry = list_entry(node, struct driver, node);
    driver->ops.probe = sample_probe;
    driver->count++;
    driver->count = 3;
    driver->count += 2;
    int copy = driver->count;
    *driver->pointer = 4;
    driver->values[1] = 8;
    forward_value(&driver->count);
    driver->ops.probe(dev);
    (void)sizeof(driver->count);
    (void)owner; (void)entry; (void)copy;
}
#if 0
static void disabled(struct driver *driver) { driver->count = 999; }
#endif
